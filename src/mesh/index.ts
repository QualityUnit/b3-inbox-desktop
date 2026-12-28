import { ChatBuffer, page as chatPage, type ChatRequest } from '../team/chatTransport'
import { createHash, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { privateAddress, endpoint, fingerprint } from '../peer/address'
import { peerRequest } from '../peer/client'
import type { Operation } from '../team/protocol'
import { Log, member } from './log'

const credential = z.string().regex(/^[!-~]{32,512}$/)
const link = z
  .object({
    url: z.string(),
    pin: z.string().regex(/^[0-9a-f]{64}$/),
    token: credential,
    acceptToken: credential,
  })
  .strict()
const file = z.string().refine(isAbsolute)
const config = member
  .extend({
    chat: z.boolean().default(false),
    cert: file,
    key: file,
    db: file,
    address: z.string().refine(privateAddress).default('127.0.0.1'),
    port: z.number().int().min(0).max(65535).default(7361),
    peers: z.array(link).max(32),
  })
  .strict()
export type MeshConfig = z.input<typeof config>
const digest = (token: string) => createHash('sha256').update(token).digest('hex')

export async function startMesh(input: MeshConfig) {
  const c = config.parse(input)
  const cert = readFileSync(c.cert),
    key = readFileSync(c.key)
  const pin = fingerprint(new X509Certificate(cert))
  const pins = new Set([pin]),
    tokens = new Set<string>(),
    accepted = new Set<string>()
  for (const p of c.peers) {
    endpoint(p.url)
    if (pins.has(p.pin)) throw Error('Use distinct mesh device certificates.')
    pins.add(p.pin)
    for (const t of [p.token, p.acceptToken]) {
      if (tokens.has(t)) throw Error('Use separate mesh credentials for each direction.')
      tokens.add(t)
    }
    accepted.add(digest('Bearer ' + p.acceptToken))
  }
  const chat = new ChatBuffer(),
    positions = new Map<string, number>()
  const log = new Log(c.db, member.parse(c))
  try {
    // Use the existing pinned peer transport's pull endpoint. Never accept remote
    // writes. Each participant independently pulls from its configured neighbors.
    const server = createServer(
      {
        cert,
        key,
        minVersion: 'TLSv1.3',
        handshakeTimeout: 8000,
        requestTimeout: 10000,
        headersTimeout: 8000,
      },
      async (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Connection', 'close')
        const fail = (status: number) => res.writeHead(status).end('{}')
        if (req.method !== 'POST' || (req.url !== '/v1/packages' && !(c.chat && req.url === '/v1/chat')))
          return fail(404)
        if (
          !privateAddress(req.socket.remoteAddress || '') ||
          !accepted.has(digest(req.headers.authorization || ''))
        )
          return fail(403)
        try {
          const chunks: Buffer[] = []
          let size = 0
          for await (const chunk of req) {
            size += chunk.length
            if (size > 16384) return fail(413)
            chunks.push(chunk)
          }
          if (req.url === '/v1/chat')
            return res.end(
              JSON.stringify(
                chat.handle(JSON.parse(Buffer.concat(chunks).toString()), c.host, c.scope, true),
              ),
            )
          res.end(JSON.stringify(log.feed(JSON.parse(Buffer.concat(chunks).toString()))))
        } catch {
          fail(400)
        }
      },
    )
    server.maxConnections = 32
    server.setTimeout(12000, (socket) => socket.destroy())
    server.listen(c.port, c.address)
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Mesh bind failed.')
    const reachable = new Set<string>()
    let closed = false
    const pull = async (peer: z.infer<typeof link>) => {
      try {
        // Bounded catch-up keeps foreground activity responsive.
        for (let i = 0; i < 4 && !closed; i++) {
          const result = await peerRequest(
            peer.url,
            peer.pin,
            peer.token,
            '/v1/packages',
            log.request(peer.pin),
          )
          if (log.receive(peer.pin, result) < 8) break
        }
        reachable.add(peer.pin)
      } catch {
        reachable.delete(peer.pin)
      }
    }
    let pending: Promise<void> | undefined
    const sync = () =>
      (pending ??= Promise.all(c.peers.map(pull))
        .then(() => {})
        .finally(() => {
          pending = undefined
        }))
    const timer = setInterval(() => {
      chat.prune()
      void sync()
    }, 8000)
    timer.unref()
    void sync()
    return {
      url: c.url,
      pin,
      endpoint: new URL('https://' + c.address + ':' + address.port).origin,
      sync,
      status: () =>
        reachable.size +
        '/' +
        c.peers.length +
        ' peers reachable' +
        (c.chat ? ' · Chat enabled' : ' · Drafts only'),
      async chat(input: ChatRequest) {
        if (!c.chat || closed) throw Error('Enable chat on this mesh node.')
        const local = () => chat.handle(input, c.host, c.scope)
        if (input.op !== 'poll') return local()
        local()
        await Promise.allSettled(
          c.peers.map(async (peer) => {
            const response = chatPage.parse(
              await peerRequest(peer.url, peer.pin, peer.token, '/v1/chat', {
                ...input,
                after: positions.get(peer.pin) ?? 0,
              }),
            )
            if (closed) return
            for (const row of response.items) {
              const ttl = row.expiresAt - Math.floor(Date.now() / 1000)
              if (ttl > 0)
                chat.handle(
                  {
                    host: c.host,
                    department: c.scope,
                    op: 'publish',
                    kind: row.kind,
                    id: row.id,
                    cipher: row.cipher,
                    ttl,
                  },
                  c.host,
                  c.scope,
                )
            }
            positions.set(peer.pin, response.cursor)
          }),
        )
        return local()
      },
      call: (author: string, op: Operation) => log.call(author, op),
      async close() {
        if (closed) return
        closed = true
        chat.clear()
        clearInterval(timer)
        const stopped = once(server, 'close')
        server.close()
        server.closeAllConnections()
        await Promise.allSettled([pending, stopped])
        log.db.close()
      },
    }
  } catch (e) {
    log.db.close()
    throw e
  }
}

let active: Awaited<ReturnType<typeof startMesh>> | undefined
let starting = false
export async function startMeshFromEnv(): Promise<{ close(): Promise<void> } | undefined> {
  const path = process.env.B3_MESH_CONFIG
  if (!path) return
  if (active || starting || !isAbsolute(path)) throw Error('Use a single absolute B3_MESH_CONFIG file.')
  starting = true
  try {
    const running = await startMesh(JSON.parse(readFileSync(path, 'utf8')))
    active = running
    return {
      async close() {
        if (active === running) active = undefined
        await running.close()
      },
    }
  } finally {
    starting = false
  }
}
export async function meshCall(url: string, author: string, op: Operation): Promise<unknown> {
  if (!active || active.url !== url) throw Error('Start the configured mesh before sharing.')
  return active.call(author, op)
}
export async function meshChat(url: string, req: ChatRequest) {
  if (!active || active.url !== url) throw Error('Start the configured mesh.')
  return active.chat(req)
}
export function meshStatus(url: string): string {
  return active?.url === url ? active.status() : 'Mesh unavailable'
}
