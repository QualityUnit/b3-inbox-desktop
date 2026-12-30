import WebSocket from 'ws'
import type { OrganizationChat } from './organizationChat'
import type { Team } from './client'
import { z } from 'zod'

// Only a one-use, short-lived wake ticket leaves the authenticated HTTPS client.
// No message contents, workspace credentials or cryptographic keys reach the renderer.
const registration = z.strictObject({
  endpoint: z
    .string()
    .regex(/^wss:\/\/[a-z0-9]{8,14}\.execute-api\.eu-central-1\.amazonaws\.com\/live$/),
  ticket: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}\.[A-Za-z0-9_-]{43}$/),
})
export class ChatWake {
  private current?: Team | OrganizationChat
  private socket?: WebSocket
  private epoch = 0
  private attempt = 0
  private until = 0
  private pending?: ReturnType<typeof setTimeout>
  private listener?: () => void
  private trying = false
  constructor(
    private create = (url: string, opts: WebSocket.ClientOptions) => new WebSocket(url, opts),
  ) {}
  stop() {
    clearTimeout(this.pending)
    this.pending = this.listener = undefined
    this.epoch++
    this.current = undefined
    this.socket?.terminate()
    this.socket = undefined
    this.trying = false
    this.attempt = 0
  }
  get live() {
    return this.socket?.readyState === WebSocket.OPEN && Date.now() < this.until
  }
  async watch(team: Team | OrganizationChat | undefined, notify: () => void) {
    if (this.current !== team) this.stop()
    this.listener = notify
    if (
      !team ||
      team.mode !== 'cloud' ||
      team.url !== 'https://sync.b3inbox.com' ||
      this.trying ||
      this.live ||
      Date.now() < this.attempt
    )
      return
    this.stop()
    this.current = team
    this.listener = notify
    const epoch = this.epoch
    this.trying = true
    this.attempt = Date.now() + 30000
    try {
      const grant = registration.parse(await team.chat({ op: 'subscribe' }))
      if (epoch !== this.epoch) return
      const ws = this.create(grant.endpoint, {
        headers: { Authorization: 'Bearer ' + grant.ticket },
        handshakeTimeout: 8000,
        followRedirects: false,
        maxPayload: 64,
        perMessageDeflate: false,
      })
      this.socket = ws
      this.until = Date.now() + 260000
      ws.on('error', () => ws.terminate())
      ws.on('message', (data) => {
        if (epoch !== this.epoch || String(data) !== 'refresh' || this.pending) return
        this.pending = setTimeout(() => {
          this.pending = undefined
          if (epoch === this.epoch) this.listener?.()
        }, 50)
      })
      ws.on('open', () => {
        if (epoch === this.epoch) this.listener?.()
      })
    } catch {
      /* Offline or older servers continue polling. */
    } finally {
      if (epoch === this.epoch) this.trying = false
    }
  }
}
