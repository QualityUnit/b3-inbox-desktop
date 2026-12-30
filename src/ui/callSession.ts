import { preferEfficientVideo } from './videoCodec'
import {portalShare} from './portalShare'
import { Assistance, tune, stopTuning } from './assistance'
declare const B3_RUST_REMOTE: boolean
const networkWorker = typeof B3_RUST_REMOTE !== 'undefined' && B3_RUST_REMOTE
  ? () => new Worker(new URL('./network.worker.ts', import.meta.url), { type: 'module' })
  : undefined
import { z } from 'zod'

export const maxParticipants = 6
const member = z.string().min(1).max(512)
const envelope = z.object({
  v: z.literal(1),
  call: z.uuid(),
  at: z.number().int(),
  room: z.string().min(1).max(1024),
})
const roster = z
  .array(member)
  .min(2)
  .max(maxParticipants)
  .refine((ids) => new Set(ids).size === ids.length)
const signal = z.discriminatedUnion('type', [
  envelope.extend({ type: z.literal('invite'), members: roster, video: z.boolean() }),
  envelope.extend({ type: z.literal('join') }),
  envelope.extend({ type: z.literal('leave') }),
  envelope.extend({ type: z.literal('members'), members: roster, seq: z.number().int().positive() }),
  envelope.extend({ type: z.literal('offer'), sdp: z.string().min(1).max(48000) }),
  envelope.extend({ type: z.literal('answer'), sdp: z.string().min(1).max(48000) }),
])
type Signal = z.infer<typeof signal>
type Invite = Extract<Signal, { type: 'invite' }>
export type Party = { id: string; name: string }
export type CallOptions = {
  groupCalls?:boolean
  canHostControl?: boolean
  me: string
  room: string
  peers: Party[]
  iceServers: RTCIceServer[]
  getIceServers?: () => Promise<RTCIceServer[]>
  send: (target: string, payload: string) => Promise<void>
}
export type CallView = {
  phase: 'idle' | 'incoming' | 'starting' | 'calling' | 'live'
  error?: string
  invite?: Invite
  local?: MediaStream
  source?: 'camera' | 'screen'
  assistance?: Assistance
  low?: boolean
  muted?: boolean
  changing?: boolean
  remote: { id: string; stream?: MediaStream; video: boolean }[]
}
type Link = {
  pc: RTCPeerConnection
  assistance?: Assistance
  stream: MediaStream
  video?: RTCRtpSender
  timer?: ReturnType<typeof setTimeout>
}
type Session = {
  invite: Invite
  servers: RTCIceServer[]
  pending?: ReturnType<typeof setTimeout>
  local?: MediaStream
  source?: 'camera' | 'screen'
  phase: 'incoming' | 'starting' | 'calling'
  accepted: Set<string>
  dismissed: Set<string>
  seq: number
  links: Map<string, Link>
  early: Map<string, string>
  timeout?: ReturnType<typeof setTimeout>
  low?: boolean
  changing: boolean
}
function stop(stream?: MediaStream) {
  stream?.getTracks().forEach((track) => track.stop())
}
const camera = { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 18, max: 24 } }

// One authenticated room, one call. The inviting peer admits only the invited
// identities. Each pair negotiates once, in invitation order, without trickle ICE.
export class CallSession {
  private current?: Session
  private closed = false
  private problem?: string
  private seen = new Map<string, number>()
  constructor(
    private options: () => CallOptions,
    private render: (view: CallView) => void,
  ) {}
  private update() {
    if (this.closed) return
    const c = this.current
    const remote: CallView['remote'] = []
    if (c)
      for (const id of c.invite.members) {
        if (id === this.options().me || c.dismissed.has(id)) continue
        const link = c.links.get(id)
        remote.push({
          id,
          stream: link?.stream,
          video: !!link?.stream.getVideoTracks().some((t) => !t.muted && t.readyState === 'live'),
        })
      }
    const live = !!c && [...c.links.values()].some((l) => l.pc.connectionState === 'connected')
    this.render({
      phase: live ? 'live' : (c?.phase ?? 'idle'),
      invite: c?.invite,
      error: this.problem,
      local: c?.local,
      muted: c?.local?.getAudioTracks()[0]?.enabled === false,
      source: c?.source,
      low: c?.low,
      assistance:
        live && c?.invite.members.length === 2 ? [...c.links.values()][0]?.assistance : undefined,
      remote,
      changing: c?.changing,
    })
  }
  private authorized(id: string) {
    return id !== this.options().me && this.options().peers.some((p) => p.id === id)
  }
  private async send(c: Session, to: string, type: Signal['type'], extra: object = {}) {
    if (!this.authorized(to)) return
    await this.options().send(
      to,
      JSON.stringify({ v: 1, type, ...(c.invite.members.length>2?{group:true}:{}), room: c.invite.room, call: c.invite.call, at: Date.now(), ...extra }),
    )
  }
  private host(c: Session) {
    return c.invite.members[0] === this.options().me
  }
  private open(invite: Invite, incoming: boolean) {
    this.problem = undefined
    const c: Session = {
      invite,
      servers: [],
      phase: incoming ? 'incoming' : 'starting',
      accepted: new Set([invite.members[0]]),
      dismissed: new Set(),
      links: new Map(),
      early: new Map(),
      seq: 0,
      changing: false,
    }
    this.current = c
    this.seen.set(invite.call, Date.now())
    if (this.seen.size > 512) this.seen.delete(this.seen.keys().next().value!)
    this.expire(c, incoming ? Math.max(1, 45000 - (Date.now() - invite.at)) : 45000)
    this.update()
    return c
  }
  private expire(c: Session, ms: number) {
    clearTimeout(c.timeout)
    c.timeout = setTimeout(() => {
      if (this.current === c) this.end('Call timed out.')
    }, ms)
  }
  start(ids: string[], video: boolean) {
    const { me, room } = this.options()
    if (ids.length>1 && !this.options().groupCalls)return
    if (this.closed || this.current || ids.some((i) => !this.authorized(i))) return
    const invite = signal.safeParse({
      v: 1,
      type: 'invite',
      members: [me, ...ids],
      video,
      room,
      at: Date.now(),
      call: crypto.randomUUID(),
    })
    if (!invite.success || invite.data.type !== 'invite') return
    return this.capture(this.open(invite.data, false), video)
  }
  accept(video: boolean) {
    if (this.current?.phase === 'incoming') return this.capture(this.current, video)
  }
  private async capture(c: Session, video: boolean) {
    c.phase = 'starting'
    this.update()
    try {
      const local = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: video ? camera : false,
      })
      if (this.current !== c) {
        stop(local)
        return
      }
      c.local = local
      c.source = video ? 'camera' : undefined
      const mic = local.getAudioTracks()[0]
      if (!mic) throw Error()
      mic.onended = () => {
        if (this.current === c) this.end('Microphone disconnected.')
      }
      const track = local.getVideoTracks()[0]
      if (track) this.observeVideo(c, track)
      const { getIceServers, iceServers } = this.options()
      if (getIceServers) {
        try {
          c.servers = await getIceServers()
        } catch {
          if (this.current === c)
            this.end('Call relay unavailable. Check your connection and try again.')
          return
        }
        if (this.current !== c) return
      } else c.servers = iceServers
      this.expire(c, 45000)
      c.phase = 'calling'
      this.update()
      if (this.host(c)) {
        // Unanswered invitations must not keep an unattended microphone open
        // after the last connected teammate leaves a group.
        c.pending = setTimeout(() => {
          for (const id of c.invite.members.slice(1)) if (!c.accepted.has(id)) this.drop(c, id)
        }, 45000)
        for (const id of c.invite.members.slice(1)) {
          void this.send(c, id, 'invite', { members: c.invite.members, video }).catch(() =>
            this.drop(c, id, 'Could not deliver the invitation.'),
          )
        }
      } else {
        await this.send(c, c.invite.members[0], 'join')
      }
    } catch {
      if (this.current === c)
        this.end(c.local ? 'Could not join this call.' : 'Check your microphone and camera permissions.')
    }
  }
  async receive(from: string, payload: string) {
    if (this.closed || !this.authorized(from) || payload.length > 60000) return
    let data: unknown
    try {
      data = JSON.parse(payload)
    } catch {
      return
    }
    const parsed = signal.safeParse(data)
    if (!parsed.success) return
    const m = parsed.data
    const { room, me } = this.options()
    if (m.room !== room || Date.now() - m.at > 45000 || m.at > Date.now() + 10000) return
    const c = this.current
    if (m.type === 'invite') {
      if (
        c ||
        (m.members.length>2&&!this.options().groupCalls)||
        this.seen.has(m.call) ||
        m.members[0] !== from ||
        !m.members.includes(me) ||
        m.members.some((id) => id !== me && !this.authorized(id))
      )
        return
      this.open(m, true)
      return
    }
    if (!c || m.call !== c.invite.call || !c.invite.members.includes(from) || c.dismissed.has(from))
      return
    if (m.type === 'leave') {
      if (from === c.invite.members[0]) this.end(undefined, false)
      else if (this.host(c) || c.accepted.has(from)) this.drop(c, from)
      return
    }
    if (!c.local || c.phase !== 'calling') return
    if (m.type === 'join') {
      if (!this.host(c) || c.accepted.has(from)) return
      if (c.timeout) this.expire(c, 45000)
      c.accepted.add(from)
      this.broadcast(c)
      await this.offer(c, from)
      return
    }
    if (m.type === 'members') {
      if (
        from !== c.invite.members[0] ||
        m.seq <= c.seq ||
        m.members[0] !== from ||
        !m.members.includes(me) ||
        m.members.some((id) => !c.invite.members.includes(id))
      )
        return
      c.seq = m.seq
      for (const id of c.accepted) if (!m.members.includes(id)) this.remove(c, id)
      c.accepted = new Set(m.members)
      for (const id of m.members) {
        if (id === me || c.links.has(id) || c.dismissed.has(id)) continue
        if (this.first(c, id)) void this.offer(c, id)
        else if (c.early.has(id)) void this.answer(c, id, c.early.get(id)!)
      }
      this.update()
      return
    }
    if (m.type === 'offer' && !this.first(c, from) && !c.links.has(from)) {
      if (!c.accepted.has(from)) c.early.set(from, m.sdp)
      else await this.answer(c, from, m.sdp)
    } else if (m.type === 'answer' && this.first(c, from)) {
      const link = c.links.get(from)
      if (link?.pc.signalingState !== 'have-local-offer') return
      try {
        await link.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp })
      } catch {
        this.drop(c, from, 'Could not connect to a participant.')
      }
    }
  }
  private first(c: Session, id: string) {
    return c.invite.members.indexOf(this.options().me) < c.invite.members.indexOf(id)
  }
  private broadcast(c: Session) {
    const members = c.invite.members.filter((id) => c.accepted.has(id))
    const seq = ++c.seq
    for (const id of members.slice(1))
      void this.send(c, id, 'members', { members, seq }).catch(() =>
        this.drop(c, id, 'Participant unreachable.'),
      )
  }
  private link(c: Session, id: string) {
    const pc = new RTCPeerConnection({
      iceServers: c.servers,
      bundlePolicy: 'max-bundle',
    })
    const link: Link = { pc, stream: new MediaStream() }
    c.links.set(id, link)
    if (c.invite.members.length === 2 && pc.createDataChannel) {
      const channel = pc.createDataChannel('b3-attended-1', { negotiated: true, id: 10, ordered: true })
      link.assistance = new Assistance(
        channel,
        id,
        () =>
          this.current === c &&
          c.links.get(id) === link &&
          this.authorized(id) &&
          this.options().canHostControl === true &&
          pc.connectionState === 'connected' &&
          c.source === 'screen' &&
          c.local?.getVideoTracks()[0]?.readyState === 'live' &&
          !c.local.getVideoTracks()[0].muted,
        (error) => {
          if (this.current === c) {
            if (error) this.problem = error
            this.update()
          }
        },
      )
    }
    link.timer = setTimeout(() => this.drop(c, id, 'Connection timed out. Check relay settings.'), 40000)
    pc.ontrack = ({ track }) => {
      if (c.links.get(id) !== link) return
      link.stream.addTrack(track)
      track.onmute = track.onunmute = track.onended = () => this.update()
      this.update()
    }
    pc.onconnectionstatechange = () => {
      if (this.current !== c || c.links.get(id) !== link) return
      if (pc.connectionState !== 'connected') {
        link.assistance?.stop()
        stopTuning(link.video)
      }
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed')
        return this.drop(c, id, 'Connection lost.')
      if (pc.connectionState === 'connected') {
        if (link.video)
          void tune(link.video, c.source === 'screen', !!c.low, c.invite.members.length - 1, networkWorker)
        clearTimeout(link.timer)
        clearTimeout(c.timeout)
        c.timeout = undefined
      } else if (pc.connectionState === 'disconnected') {
        clearTimeout(link.timer)
        link.timer = setTimeout(() => this.drop(c, id, 'Connection lost.'), 12000)
      }
      this.update()
    }
    return link
  }
  private async offer(c: Session, id: string) {
    try {
      const link = this.link(c, id)
      const pc = link.pc
      pc.addTransceiver(c.local!.getAudioTracks()[0], { direction: 'sendrecv' })
      link.video = pc.addTransceiver(c.local!.getVideoTracks()[0] ?? 'video', {
        direction: 'sendrecv',
      }).sender
      await preferEfficientVideo(pc)
      if (this.current !== c || c.links.get(id) !== link) return
      await this.signalDescription(c, id, pc, await pc.createOffer())
    } catch {
      this.drop(c, id, 'Could not start the connection.')
    }
  }
  private async answer(c: Session, id: string, sdp: string) {
    try {
      const link = this.link(c, id)
      const pc = link.pc
      await pc.setRemoteDescription({ type: 'offer', sdp })
      if (this.current !== c || !c.links.has(id)) return
      const transceivers = pc.getTransceivers()
      if (
        transceivers.length !== 2 ||
        new Set(transceivers.map((t) => t.receiver.track.kind)).size !== 2
      )
        throw Error()
      for (const t of transceivers) {
        const video = t.receiver.track.kind === 'video'
        if (video) link.video = t.sender
        t.direction = 'sendrecv'
        await t.sender.replaceTrack(
          video ? (c.local!.getVideoTracks()[0] ?? null) : c.local!.getAudioTracks()[0],
        )
      }
      await preferEfficientVideo(pc)
      if (this.current !== c || c.links.get(id) !== link) return
      await this.signalDescription(c, id, pc, await pc.createAnswer())
    } catch {
      this.drop(c, id, 'Could not answer the call.')
    }
  }
  private async signalDescription(
    c: Session,
    id: string,
    pc: RTCPeerConnection,
    sdp: RTCSessionDescriptionInit,
  ) {
    await pc.setLocalDescription(sdp)
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          pc.onicegatheringstatechange = null
          resolve()
        }
        const timer = setTimeout(done, 8000)
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') done()
        }
      })
    }
    if (this.current !== c || c.links.get(id)?.pc !== pc) return
    const desc = pc.localDescription
    if (!desc || desc.sdp.length > 48000) throw Error()
    await this.send(c, id, desc.type === 'offer' ? 'offer' : 'answer', { sdp: desc.sdp })
  }
  mute() {
    const track = this.current?.local?.getAudioTracks()[0]
    if (track) {
      track.enabled = !track.enabled
      this.update()
    }
  }
  private observeVideo(c: Session, track: MediaStreamTrack) {
    track.onmute = () => {
      if (this.current === c && c.source === 'screen' && c.local?.getVideoTracks()[0] === track)
        for (const link of c.links.values()) link.assistance?.stop()
    }
    track.onended = () => {
      if (this.current === c && c.local?.getVideoTracks()[0] === track) this.clearVideo(c)
    }
  }
  async quality(low: boolean) {
    const c = this.current
    if (!c || c.source !== 'screen') return
    const track = c.local?.getVideoTracks()[0]
    c.low = low
    this.update()
    try {
      await track?.applyConstraints({
        width: { max: low ? 1280 : 2560 },
        height: { max: low ? 800 : 1600 },
        frameRate: { max: low ? 5 : 18 },
      })
    } catch {
      if (this.current === c)
        this.problem = 'Capture limits unavailable. Using sender bandwidth controls.'
    }
    if (this.current === c && c.low === low && c.source === 'screen' && c.local?.getVideoTracks()[0] === track) {
      await Promise.all(
        [...c.links.values()].map(
          (l) => l.video && tune(l.video, true, low, c.invite.members.length - 1, networkWorker),
        ),
      )
      this.update()
    }
  }
  private clearVideo(c: Session) {
    if (c.source === 'screen') for (const l of c.links.values()) l.assistance?.stop()
    for (const t of c.local!.getVideoTracks()) {
      t.stop()
      c.local!.removeTrack(t)
    }
    c.source = undefined
    for (const l of c.links.values()) {
      stopTuning(l.video)
      void l.video?.replaceTrack(null).catch(() => {})
    }
    this.update()
  }
  private portalCapture?: AbortController
  async video(source: 'screen' | 'camera', assisted=false) {
    const c = this.current
    if (!c?.local || c.changing) return
    this.problem = undefined
    if (c.source === source) {
      this.clearVideo(c)
      return
    }
    c.changing = true
    this.update()
    try {
      const stream =
        source === 'screen'
          ? assisted ? await portalShare((this.portalCapture=new AbortController()).signal) : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
          : await navigator.mediaDevices.getUserMedia({ video: camera, audio: false })
      const track = stream.getVideoTracks()[0]
      if (this.current !== c || !track) {
        stop(stream)
        return
      }
      this.clearVideo(c)
      c.local.addTrack(track)
      c.source = source
      this.observeVideo(c, track)
      if (source === 'screen') track.contentHint = 'detail'
      await Promise.all([...c.links.values()].map((l) => l.video?.replaceTrack(track)))
      if (source === 'screen') await this.quality(!!c.low)
      else
        for (const l of c.links.values())
          if (l.video) void tune(l.video, false, false, c.invite.members.length - 1)
    } catch {
      if (this.current === c) {
        if (c.source === source) this.clearVideo(c)
        this.problem =
          source === 'screen' ? 'Screen sharing cancelled or unavailable.' : 'Camera unavailable.'
      }
    } finally {
      c.changing = false
      this.update()
    }
  }
  private remove(c: Session, id: string) {
    c.dismissed.add(id)
    c.early.delete(id)
    c.accepted.delete(id)
    const link = c.links.get(id)
    if (!link) return
    c.links.delete(id)
    clearTimeout(link.timer)
    stopTuning(link.video)
    link.assistance?.close()
    link.pc.onconnectionstatechange = null
    link.pc.close()
    stop(link.stream)
  }
  private drop(c: Session, id: string, problem?: string) {
    if (this.current !== c || c.dismissed.has(id)) return
    this.remove(c, id)
    if (
      id === c.invite.members[0] ||
      c.invite.members.every((p) => p === this.options().me || c.dismissed.has(p))
    )
      return this.end(problem)
    if (this.host(c)) {
      if (!c.timeout && c.accepted.size === 1) return this.end(problem)
      this.broadcast(c)
    }
    this.problem = problem
    this.update()
  }
  checkPeers() {
    const c = this.current
    if (!c) return
    if(c.invite.members.length>2&&!this.options().groupCalls)return this.end('Group calling is no longer available.',false)
    if (!this.options().canHostControl)
      for (const link of c.links.values()) if (link.assistance?.hosting || link.assistance?.pending) link.assistance.stop()
    for (const id of c.invite.members)
      if (id !== this.options().me && !this.authorized(id))
        this.drop(c, id, 'Participant left the room.')
  }
  end(problem?: string, notify = true) {
    this.portalCapture?.abort()
    const c = this.current
    if (!c) return
    this.current = undefined
    clearTimeout(c.timeout)
    clearTimeout(c.pending)
    stop(c.local)
    for (const id of c.invite.members) {
      if (
        notify &&
        !c.dismissed.has(id) &&
        id !== this.options().me &&
        (this.host(c) || id === c.invite.members[0])
      )
        void this.send(c, id, 'leave').catch(() => {})
      this.remove(c, id)
    }
    this.problem = problem
    this.update()
  }
  dispose() {
    this.closed = true
    this.end()
  }
}
