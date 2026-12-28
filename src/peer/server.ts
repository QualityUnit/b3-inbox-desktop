import { ChatBuffer } from '../team/chatTransport'
import { createServer } from 'node:https'
import { createHash, X509Certificate } from 'node:crypto'
import { readFileSync, openSync, closeSync, statSync } from 'node:fs'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { Board } from '../team/server'
import { Conflict } from '../team/transition'
import { operation, isSealed, type Operation, type RecordData } from '../team/protocol'
import { endpoint, fingerprint, privateAddress } from './address'
import { exportPage, getPackage, initPackages, pullPage, savePackage } from './packages'

const field = z.string().trim().min(1).max(512)
const file = z.string().refine(isAbsolute)
const token = z.string().regex(/^[!-~]{32,512}$/)
const scope = z.object({ host: field, scope: field })
const grant = scope.extend({ token, agent: field, packagesOnly: z.boolean().optional() }).strict()
const source = scope.extend({ url: field, pin: z.string().regex(/^[0-9a-f]{64}$/), token }).strict()
const feed = scope.extend({ after: z.number().int().nonnegative() }).strict()
const schema = z
  .object({
    chat: z.boolean().default(false),
    address: z.string().refine(privateAddress).default('127.0.0.1'),
    port: z.number().int().min(0).max(65535).default(7360),
    cert: file,
    key: file,
    db: file,
    grants: z.array(grant).min(1),
    role: z.enum(['coordinator', 'replica']).default('coordinator'),
    sources: z.array(source).max(32).default([]),
  })
  .strict()
export type PeerConfig = z.input<typeof schema>
type Grant = z.output<typeof grant>
export type RunningPeer = {
  url: string
  pin: string
  close: () => Promise<void>
  replicateNow: () => Promise<void>
}
const digest = (token: string) => createHash('sha256').update(token).digest('hex')

function config(input: PeerConfig) {
  const c = schema.parse(input)
  if (new Set(c.grants.map((g) => g.token)).size !== c.grants.length)
    throw Error('Use a distinct token for each peer grant.')
  const pulling = c.sources.length > 0
  if ((c.role === 'replica') !== pulling) throw Error('Only replicas must specify one or more sources.')
  for (const s of c.sources) endpoint(s.url)
  return c
}

export function readPeerConfig(path: string): PeerConfig {
  if (!isAbsolute(path)) throw Error('Set B3_PEER_CONFIG to an absolute path.')
  return config(JSON.parse(readFileSync(path, 'utf8')))
}

// Only this explicit operator command may create the persistent identity and claim store.
export function initPeer(input: PeerConfig) {
  const c = config(input)
  const pin = fingerprint(new X509Certificate(readFileSync(c.cert)))
  closeSync(openSync(c.db, 'wx', 0o600))
  const db = new DatabaseSync(c.db)
  try {
    db.exec('begin immediate;create table identity(pin text,role text);')
    db.prepare('insert into identity values (?,?)').run(pin, c.role)
    if (c.role === 'coordinator') new Board(db)
    initPackages(db)
    db.exec('commit')
  } finally {
    db.close()
  }
  return pin
}

function apply(db: DatabaseSync, board: Board | undefined, g: Grant, op: Operation) {
  const keys = op.op === 'read' ? op.keys : [op.key]
  if (keys.some((k) => k.host !== g.host || k.department !== g.scope)) return
  const knowledge = keys.every((k) => k.id.startsWith('k.'))
  if (!knowledge && (!board || g.packagesOnly || keys.some((k) => k.id.startsWith('k.')))) return
  if (op.op !== 'read') {
    if (!board || g.packagesOnly) return
    if (!knowledge) return board.apply(g.agent, op)
    if (op.op === 'save') return savePackage(db, op, g.agent)
    return
  }
  const rows: RecordData[] = []
  let size = 0
  for (const key of keys) {
    const row = knowledge
      ? getPackage(db, key)
      : (board!.apply(g.agent, { op: 'read', keys: [key] }) as RecordData[])[0]
    if (!row) continue
    size += row.body.length
    if (size > 6_000_000) throw new RangeError()
    rows.push(row)
  }
  return rows
}

export async function startPeer(input: PeerConfig): Promise<RunningPeer> {
  const c = config(input)
  const cert = readFileSync(c.cert),
    key = readFileSync(c.key)
  const pin = fingerprint(new X509Certificate(cert))
  const chat = new ChatBuffer()
  const auth = new Map(c.grants.map((g) => [digest('Bearer ' + g.token), g]))
  if (!statSync(c.db).isFile()) throw Error('Missing peer store.')
  const db = new DatabaseSync(c.db)
  try {
    const identity = db.prepare('select * from identity').get()
    if (identity?.pin !== pin || identity.role !== c.role)
      throw Error('Peer identity mismatch. Restore the original database and certificate.')
    // Board creates missing tables, so check before constructing it.
    if (c.role === 'coordinator') db.prepare('select claim from drafts limit 1').get()
    db.prepare('select seq from packages limit 1').get()
    const board = c.role === 'coordinator' ? new Board(db) : undefined
    board?.sweep()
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
        if (!privateAddress(req.socket.remoteAddress || '')) return fail(403)
        if (req.method !== 'POST' || !['/v1/drafts', '/v1/packages', '/v1/chat'].includes(req.url || ''))
          return fail(404)
        const g = auth.get(digest(req.headers.authorization || ''))
        if (!g) return fail(401)
        try {
          let bytes = 0
          const chunks: Buffer[] = []
          for await (const chunk of req) {
            bytes += chunk.length
            if (bytes > 400000) return fail(413)
            chunks.push(chunk)
          }
          const obj = JSON.parse(Buffer.concat(chunks).toString())
          if (req.url === '/v1/chat') {
            if (!c.chat || !board || g.packagesOnly) return fail(403)
            return res.end(JSON.stringify(chat.handle(obj, g.host, g.scope)))
          }
          if (req.url === '/v1/packages') {
            const { after, host, scope } = feed.parse(obj)
            if (!g.packagesOnly || g.host !== host || g.scope !== scope || !board) return fail(403)
            return res.end(JSON.stringify(exportPage(db, g, after)))
          }
          const op = operation.parse(obj)
          if (!isSealed(op)) return fail(400)
          const result = apply(db, board, g, op)
          if (!result) return fail(403)
          res.end(JSON.stringify(result))
        } catch (e) {
          fail(e instanceof Conflict ? 409 : e instanceof RangeError ? 413 : 400)
        }
      },
    )
    server.maxConnections = 64
    server.setTimeout(12000, (socket) => socket.destroy())
    server.listen(c.port, c.address)
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Peer bind failed.')
    const url = new URL('https://' + c.address + ':' + address.port).origin
    let inFlight: Promise<void> | undefined
    const replicateNow = () =>
      (inFlight ??= (async () => {
        const results = await Promise.allSettled(c.sources.map((s) => pullPage(db, s)))
        if (results.some((r) => r.status === 'rejected'))
          throw Error('Peer archive pull failed. Check source and permissions.')
      })().finally(() => {
        inFlight = undefined
      }))
    const sync = () =>
      void replicateNow().catch(() =>
        console.warn('Peer archive pull failed. Check source and permissions.'),
      )
    const cleanup = setInterval(() => chat.prune(), 60000)
    cleanup.unref()
    const timer = setInterval(
      () => {
        try {
          if (board) board.sweep()
          else sync()
        } catch {
          console.warn('Peer maintenance failed.')
        }
      },
      board ? 3600000 : 30000,
    )
    timer.unref()
    if (!board) sync()
    return {
      url,
      pin,
      replicateNow,
      async close() {
        clearInterval(timer)
        clearInterval(cleanup)
        chat.clear()
        const closed = once(server, 'close')
        server.close()
        server.closeAllConnections()
        await Promise.allSettled([closed, inFlight])
        db.close()
      },
    }
  } catch (e) {
    db.close()
    throw e
  }
}

export async function startPeerFromEnv() {
  const path = process.env.B3_PEER_CONFIG
  return path ? startPeer(readPeerConfig(path)) : undefined
}
