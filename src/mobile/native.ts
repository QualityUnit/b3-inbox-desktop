import { Assembly, hostedRelay, transmit, wireLimit } from '../../mobile/relay'
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import WebSocket from 'ws'
import nacl from 'tweetnacl'

export type Read = () => {
  accountId: string
  items: { id: string; subject: string; body: string; version?: number; actions?: string[] }[]
} | null
export type Run = (input: unknown, valid: () => boolean) => Promise<void>
export type Reply = { status: number; data: unknown }
const qr = (data: object) => 'b3inbox://pair#' + Buffer.from(JSON.stringify(data)).toString('base64url')
const secret = () => randomBytes(32).toString('base64url')
const equal = (a: unknown, b: string) =>
  typeof a === 'string' && /^[\w-]{43}$/.test(a) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const response = (status: number, data: unknown = {}): Reply => ({ status, data })
const relaySchema = z.strictObject({
  relay: z
    .string()
    .max(512)
    .refine((s) => {
      if (s === hostedRelay) return true
      const u = new URL(s)
      return u.protocol === 'wss:' && s === u.origin + '/v1/mobile'
    }),
  token: z.string().regex(/^[\w-]{43,128}$/),
})
export async function relayConfig() {
  const path = process.env.B3_MOBILE_RELAY_CONFIG
  if (!path) return
  if (!isAbsolute(path)) throw Error('Use an absolute relay configuration path.')
  return relaySchema.parse(JSON.parse(await readFile(path, 'utf8')))
}

export type PhoneGate = {
  calls?: (body: unknown, valid: () => boolean) => Promise<unknown>
  calling?: () => boolean
  resetCalls?: () => void
  begin(): Promise<string | undefined>
  finish(request: string, receipt: string): Promise<void>
}
type Grant = {
  verifying?: { request: string; code: string }
  account: string
  until: number
  token: string
  pending?: string
  approved: boolean
  busy: boolean
  relay: boolean
  qrUntil?: number
  makeLink?: () => string
  roomUntil?: number
  end?: () => void
}
type OpenSocket = (url: string, options: WebSocket.ClientOptions) => WebSocket
export class Native {
  private grant?: Grant
  private timer?: NodeJS.Timeout
  constructor(
    private read: Read,
    private run: Run,
    readonly config?: z.infer<typeof relaySchema>,
    private readonly openSocket: OpenSocket = (url, options) => new WebSocket(url, options),
    private readonly gate?: PhoneGate,
  ) {}
  revoke = () => {
    this.gate?.resetCalls?.()
    const old = this.grant
    this.grant = undefined
    clearTimeout(this.timer)
    old?.end?.()
  }
  private current() {
    const g = this.grant
    if (!g) return
    try {
      if (g.until > Date.now() && (g.busy || this.read()?.accountId === g.account)) return g
    } catch {}
    this.revoke()
  }
  status() {
    const g = this.current()
    if (g)
      return {
        connected: g.approved,
        pending: g.pending,
        verifying: !!g.verifying,
        mode: g.relay ? ('relay' as const) : ('native' as const),
      }
  }
  // Only an unclaimed invitation can rotate. The original two-minute deadline never moves.
  currentCode() {
    const g = this.current()
    if (!g?.makeLink || g.pending || g.approved) return
    if (!g.qrUntil || Date.now() >= g.qrUntil) {
      g.qrUntil = Math.min(g.until, Date.now() + 10000)
      g.token = secret()
    }
    return { link: g.makeLink(), expires: g.qrUntil }
  }
  approve(code: string) {
    const g = this.current()
    if (!g || !code || !g.pending || g.pending !== code) throw Error('Check the code.')
    g.approved = true
    g.pending = undefined
    g.until = Math.min(Date.now() + 900000, g.roomUntil ?? Infinity)
    clearTimeout(this.timer)
    this.timer = setTimeout(this.revoke, g.until - Date.now()).unref()
  }
  async pair(origin?: string) {
    this.revoke()
    const data = this.read()
    if (!data?.accountId) throw Error('Select drafts first.')
    const g: Grant = {
      account: data.accountId,
      until: Date.now() + 120000,
      token: secret(),
      approved: false,
      busy: false,
      relay: !origin,
    }
    this.grant = g
    this.timer = setTimeout(this.revoke, 120000).unref()
    if (origin) {
      g.makeLink = () => qr({ origin, token: g.token })
      return this.currentCode()!.link
    }
    try {
      if (!this.config) throw Error('Relay unavailable.')
      const { relay, token } = this.config
      for (let attempt = 0; ; attempt++) {
        const room = secret(),
          key = randomBytes(32)
        try {
          await register(
            this.openSocket,
            relay,
            token,
            room,
            key,
            g,
            () => {
              if (this.grant === g) this.revoke()
            },
            async (path, body) => {
              if (this.grant !== g) throw Error('Expired')
              return this.request(path, body, undefined, true)
            },
          )
          if (this.current() !== g) throw Error('Expired')
          // Replace the secret in the existing socket's buffer, without another relay registration.
          g.makeLink = () => {
            Buffer.from(g.token, 'base64url').copy(key)
            return qr({ relay, room, key: g.token })
          }
          return this.currentCode()!.link
        } catch (error) {
          if (!(error instanceof RetryRegistration) || attempt > 0) throw error
          await new Promise<void>((done) => setTimeout(done, 350))
          if (this.current() !== g) throw Error('Expired')
        }
      }
    } catch {
      if (this.grant === g) this.revoke()
      throw Error('Could not register the phone relay.')
    }
  }
  async request(path: string, body: unknown, bearer?: string, relay = false): Promise<Reply> {
    const g = this.current()
    if (!g || g.relay !== relay) return response(401)
    if (path === '/pair') {
      if (
        !g.makeLink ||
        !g.qrUntil ||
        Date.now() >= g.qrUntil ||
        g.pending ||
        g.approved ||
        (!relay && !equal((body as { token?: unknown })?.token, g.token))
      )
        return response(401)
      const challenge = relay
        ? z
            .string()
            .regex(/^[\w-]{22}$/)
            .parse((body as { challenge: string }).challenge)
        : undefined
      g.makeLink = undefined
      g.token = secret()
      const code = String(randomInt(1000000)).padStart(6, '0')
      let passkey: string | undefined
      try {
        passkey = await this.gate?.begin()
      } catch {
        if (this.grant === g) this.revoke()
        return response(403)
      }
      if (this.current() !== g) return response(401)
      if (passkey) g.verifying = { request: passkey, code }
      else g.pending = code
      return response(202, {
        code,
        ...(passkey ? { passkey } : {}),
        ...(relay ? { challenge } : { token: g.token }),
      })
    }
    if ((!relay && !equal(bearer, g.token)) || (!g.verifying && !g.pending && !g.approved))
      return response(401)
    if (path === '/disconnect' && !relay) {
      this.revoke()
      return response(200, { ok: true })
    }
    if (g.verifying) {
      if (path !== '/passkey' || g.busy || !this.gate) return response(403)
      const { request, code } = g.verifying
      g.busy = true
      try {
        const { receipt } = z.strictObject({ receipt: z.string().regex(/^[\w-]{43}$/) }).parse(body)
        await this.gate.finish(request, receipt)
      } catch {
        if (this.grant === g) this.revoke()
        return response(403)
      } finally {
        g.busy = false
      }
      if (this.current() !== g) return response(401)
      g.verifying = undefined
      g.pending = code
      return response(200, { verified: true })
    }
    if (path === '/passkey') return response(403)
    if (g.pending) return path === '/drafts' ? response(202, { code: g.pending }) : response(403)
    if (g.busy) return response(409)
    if (path === '/calls') {
      if (!g.approved || !this.gate?.calls || !this.gate.calling?.()) return response(403)
      const valid = () =>
        this.grant === g &&
        g.approved &&
        Date.now() < g.until &&
        !!this.gate?.calling?.() &&
        this.read()?.accountId === g.account
      g.busy = true
      try {
        const data = await this.gate.calls(body, valid)
        return valid() ? response(200, data) : response(403)
      } catch {
        return response(409)
      } finally {
        g.busy = false
      }
    }
    if (path === '/drafts') {
      const flags = this.gate?.calling?.() ? { calling: true } : {}
      const data = this.read()
      if (!data || data.accountId !== g.account) return response(401)
      const items = data.items.map(({ id, version, subject, body, actions }) => ({
        id,
        version,
        subject,
        body,
        actions,
      }))
      // This revision travels inside the authenticated envelope. Always reread
      // the selection and its permissions, even when only confirming a match.
      if (relay && this.config?.relay === hostedRelay) {
        const revision = createHash('sha256')
          .update(JSON.stringify([items, flags]))
          .digest('base64url')
        const remaining = g.until - Date.now()
        return equal((body as { revision?: unknown })?.revision, revision)
          ? response(200, { remaining, revision, unchanged: true })
          : response(200, { remaining, revision, items, ...flags })
      }
      return response(200, { remaining: g.until - Date.now(), items, ...flags })
    }
    if (path !== '/action') return response(404)
    g.busy = true
    try {
      await this.run(body, () => this.grant === g && g.approved && Date.now() < g.until)
      return response(200, { ok: true })
    } catch {
      return response(409)
    } finally {
      g.busy = false
    }
  }
}

// Each connection has an independent random key. Counters are implicit and strictly ordered.
function nonce(direction: 1 | 2, seq: number, salt: Buffer) {
  const n = Buffer.alloc(24)
  if (salt.length !== 16) throw Error()
  salt.copy(n, 1)
  n[0] = direction
  n.writeUInt32BE(seq, 20)
  return n
}
class RetryRegistration extends Error {}
async function register(
  openSocket: OpenSocket,
  relay: string,
  token: string,
  room: string,
  key: Buffer,
  g: Grant,
  stop: () => void,
  request: (path: string, body: unknown) => Promise<Reply>,
) {
  const hosted = relay === hostedRelay
  const fragments = new Assembly()
  const ws = openSocket(relay, {
    maxPayload: hosted ? wireLimit : 512 * 1024,
    perMessageDeflate: false,
    handshakeTimeout: 8000,
    followRedirects: false,
  })
  return new Promise<void>((resolve, reject) => {
    let state: 'register' | 'waiting' | 'ready' = 'register',
      seq = 0,
      busy = false,
      opened = false,
      closed = false
    const timer = setTimeout(() => stop(), hosted ? 18000 : 10000)
    let partial: NodeJS.Timeout | undefined
    g.end = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      clearTimeout(partial)
      fragments.clear()
      key.fill(0)
      ws.terminate()
      reject(Error('Room closed'))
    }
    ws.on('error', (err: NodeJS.ErrnoException) => {
      if (closed) return
      // Only a transient network failure before the first registration can
      // retry. A fresh room and key are generated before showing any QR.
      if (
        hosted &&
        !opened &&
        ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(err.code ?? '')
      ) {
        reject(new RetryRegistration())
        g.end?.()
        return
      }
      stop()
    }).on('close', () => {
      if (!closed) stop()
    })
    ws.on('open', () => {
      if (closed) return
      opened = true
      ws.send(JSON.stringify({ role: 'desktop', room, token }))
    })
    ws.on('message', async (raw, binary) => {
      try {
        if (closed) return
        if ((binary && !hosted) || busy) throw Error()
        const s = raw.toString()
        if (state === 'register' && s === 'waiting') {
          clearTimeout(timer)
          state = 'waiting'
          resolve()
          return
        }
        if (state === 'waiting' && s === 'ready') {
          state = 'ready'
          if (hosted) g.roomUntil = Date.now() + 900000
          return
        }
        if (state !== 'ready') throw Error()
        const text = hosted ? fragments.accept(s, seq + 1) : s
        if (text === undefined) {
          partial ??= setTimeout(stop, 15000).unref()
          return
        }
        clearTimeout(partial)
        partial = undefined
        if (!/^[\w-]+$/.test(text) || ++seq > 900) throw Error()
        busy = true
        const bytes = Buffer.from(text, 'base64url')
        if (bytes.toString('base64url') !== text) throw Error()
        const plain = nacl.secretbox.open(bytes.subarray(16), nonce(1, seq, bytes.subarray(0, 16)), key)
        if (!plain) throw Error()
        let decoded: unknown
        try {
          decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))
        } finally {
          plain.fill(0)
        }
        const { path, body } = z
          .strictObject({
            path: z.enum(['/pair', '/passkey', '/drafts', '/action', '/calls']),
            body: z.unknown().optional(),
          })
          .parse(decoded)
        const result = await request(path, body)
        if (closed) return
        const salt = randomBytes(16)
        const payload = Buffer.from(JSON.stringify(result))
        let out: string
        try {
          out = Buffer.concat([salt, nacl.secretbox(payload, nonce(2, seq, salt), key)]).toString(
            'base64url',
          )
        } finally {
          payload.fill(0)
        }
        if (out.length > 2097152) throw Error()
        if (hosted) {
          await transmit(out, seq, randomBytes(16), (fragment) => {
            if (closed || ws.readyState !== WebSocket.OPEN || Date.now() >= g.until) return false
            ws.send(fragment)
            return true
          })
        } else ws.send(out)
        busy = false
      } catch {
        stop()
      }
    })
  })
}
