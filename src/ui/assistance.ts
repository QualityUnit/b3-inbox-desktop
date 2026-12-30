import { monitorScreen } from './network'
import type { Access, InputEvent } from '../core/assistance'
import { inputEvent } from '../core/assistance'

export function position(
  box: Pick<DOMRect, 'width' | 'height' | 'left' | 'top'>,
  w: number,
  h: number,
  x: number,
  y: number,
) {
  const scale = Math.min(box.width / w, box.height / h)
  if (!w || !h || !scale) return
  const px = (x - box.left - (box.width - w * scale) / 2) / (w * scale)
  const py = (y - box.top - (box.height - h * scale) / 2) / (h * scale)
  if (px >= 0 && px <= 1 && py >= 0 && py <= 1) return { x: px, y: py }
}
const tuning = new WeakMap<RTCRtpSender, AbortController>()
export function stopTuning(sender?: RTCRtpSender) {
  if (!sender) return
  tuning.get(sender)?.abort()
  tuning.delete(sender)
}

export async function tune(
  sender: RTCRtpSender,
  screen: boolean,
  low: boolean,
  peers: number,
  createWorker?: () => Worker,
) {
  if (sender.track?.kind === 'audio') return
  stopTuning(sender)
  const controller = new AbortController()
  tuning.set(sender, controller)
  const track = sender.track
  const maxBitrate = Math.floor((screen ? (low ? 300000 : 2400000) : 800000) / Math.max(1, peers))
  const maxFps = screen ? (low ? 5 : 18) : 24
  const apply = async (bitrate: number, fps: number) => {
    if (controller.signal.aborted || sender.track !== track) return
    const p = sender.getParameters()
    if (!p.encodings?.length) return false
    for (const enc of p.encodings) {
      enc.maxBitrate = Math.floor(bitrate / p.encodings.length)
      enc.maxFramerate = fps
    }
    p.degradationPreference = screen ? 'maintain-resolution' : 'balanced'
    await sender.setParameters(p)
    return true
  }
  try {
    if (!(await apply(maxBitrate, maxFps))) return
    if (
      screen &&
      track?.readyState === 'live' &&
      sender.track === track &&
      !controller.signal.aborted &&
      createWorker &&
      typeof sender.getStats === 'function'
    ) {
      monitorScreen(
        sender,
        maxBitrate,
        maxFps,
        controller.signal,
        async (rate, fps) => {
          await apply(rate, fps)
        },
        createWorker(),
      )
    }
  } catch {
    /* The browser still runs congestion control on unsupported encoders. */
  }
}

export class Assistance {
  hosting?: Access
  controlling?: Access
  pending = false
  private generation = 0
  private lease?: string
  private token?: string
  private remote?: string
  private timer?: ReturnType<typeof setInterval>
  private expiry?: ReturnType<typeof setTimeout>
  private seq = 0
  private ack = 0
  private active = true
  constructor(
    private channel: RTCDataChannel,
    private peer: string,
    private allowed: () => boolean,
    private update: (error?: string) => void,
    private native = (input: unknown) => window.inbox.assistance(input),
  ) {
    channel.onmessage = (e) => this.receive(e.data)
    channel.onopen = () => this.update()
    channel.onclose = channel.onerror = () => this.close()
  }
  get ready() {
    return this.active && this.channel.readyState === 'open'
  }
  private send(packet: object) {
    if (!this.ready || this.channel.bufferedAmount > 16384) return false
    try {
      this.channel.send(JSON.stringify(packet))
      return true
    } catch {
      return false
    }
  }
  async grant(access: Access) {
    if (!this.ready || !this.allowed() || this.pending || this.controlling) return
    this.stop()
    const generation = this.generation
    this.pending = true
    this.update()
    try {
      const id = await this.native({ op: 'grant', access, peer: this.peer })
      if (this.generation !== generation) return
      if (!id) return
      this.lease = id
      if (!this.ready || !this.allowed()) return this.stop()
      this.hosting = access
      this.token = crypto.randomUUID()
      this.seq = this.ack = 0
      const beat = () => {
        if (
          !this.allowed() ||
          this.seq - this.ack >= 3 ||
          !this.send({ type: 'grant', access, token: this.token, seq: ++this.seq })
        )
          this.stop()
      }
      this.timer = setInterval(beat, 800)
      beat()
    } catch (e) {
      if (this.generation === generation) this.update(String(e).slice(0, 200))
    } finally {
      if (generation === this.generation) {
        this.pending = false
        this.update()
      }
    }
  }
  private receive(data: unknown) {
    if (!this.ready || typeof data !== 'string' || data.length > 512) return
    let m
    try {
      m = JSON.parse(data)
    } catch {
      return
    }
    if (!m || typeof m.token !== 'string' || m.token.length !== 36) return
    if (
      m.type === 'grant' &&
      !this.hosting &&
      !this.pending &&
      (m.access === 'pointer' || m.access === 'keyboard')
    ) {
      const changed = this.remote !== m.token || this.controlling !== m.access
      this.remote = m.token
      this.receivedSeq = m.seq
      this.controlling = m.access
      this.send({ type: 'ack', token: m.token, seq: m.seq })
      clearTimeout(this.expiry)
      this.expiry = setTimeout(() => this.stop(), 3000)
      if (changed) this.update()
      return
    }
    if (m.type === 'stop' && (m.token === this.token || m.token === this.remote)) return this.stop(false)
    if (!this.lease || !this.hosting || this.token !== m.token || !this.allowed()) return
    if (m.type === 'ack' && Number.isInteger(m.seq) && m.seq > this.ack && m.seq <= this.seq) {
      this.ack = m.seq
      this.forward({ op: 'pulse', id: this.lease })
    } else if (m.type === 'input' && m.seq === this.ack && this.ack > 0 && this.seq - this.ack <= 1) {
      const result = inputEvent.safeParse(m.event)
      if (!result.success || (result.data.op === 'key' && this.hosting !== 'keyboard'))
        return this.stop()
      this.forward({ op: 'input', id: this.lease, event: result.data })
    }
  }
  private forward(packet: object) {
    const id = this.lease
    void this.native(packet)
      .catch(() => undefined)
      .then((ok) => {
        if (id === this.lease && ok !== id) this.stop()
      })
  }
  private receivedSeq = 0
  input(event: InputEvent) {
    if (!this.remote || !this.controlling || (event.op === 'key' && this.controlling !== 'keyboard'))
      return
    if (event.op === 'move' && this.channel.bufferedAmount > 2048) return
    if (!this.send({ type: 'input', token: this.remote, seq: this.receivedSeq, event })) this.stop()
  }
  stop(notify = true) {
    ++this.generation
    clearInterval(this.timer)
    clearTimeout(this.expiry)
    if (this.lease || this.pending) void this.native({ op: 'stop' }).catch(() => {})
    if (notify && (this.token || this.remote))
      this.send({ type: 'stop', token: this.token ?? this.remote })
    this.hosting = this.controlling = this.remote = this.lease = this.token = undefined
    this.pending = false
    this.update()
  }
  close() {
    if (!this.active) return
    this.active = false
    this.stop(false)
    this.channel.onclose = this.channel.onerror = this.channel.onmessage = this.channel.onopen = null
    this.channel.close()
  }
}
