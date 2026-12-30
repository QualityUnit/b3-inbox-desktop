import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { CallSession, type CallOptions, type CallView } from '../src/ui/callSession'

class Track {
  enabled = true
  stopped = false
  onended?: () => void
  constructor(public kind: string) {}
  stop() {
    this.stopped = true
  }
}
class Stream {
  constructor(public tracks: Track[] = []) {}
  getTracks() {
    return this.tracks
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video')
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio')
  }
  addTrack(t: Track) {
    this.tracks.push(t)
  }
  removeTrack(t: Track) {
    this.tracks = this.tracks.filter((x) => x !== t)
  }
}

function setup(t: TestContext) {
  const streams: Stream[] = []
  const relays: string[] = []
  const pcs: Connection[] = []
  const messages: { from: string; to: string; payload: string }[] = []
  const rooms = new Map<string, CallSession>()
  const view = new Map<string, CallView>()
  const restore: (() => void)[] = []
  class Connection {
    constructor(public config: RTCConfiguration) {
      pcs.push(this)
    }
    connectionState = 'new'
    signalingState = 'stable'
    iceGatheringState = 'complete'
    localDescription?: RTCSessionDescriptionInit
    onconnectionstatechange?: () => void
    transceivers: {
      receiver: { track: Track }
      sender: { replaceTrack: (v?: Track) => Promise<void> }
    }[] = []
    close() {
      this.connectionState = 'closed'
    }
    addTransceiver(t: Track | string) {
      const tr = {
        receiver: { track: new Track(typeof t === 'string' ? t : t.kind) },
        sender: { replaceTrack: async () => {} },
      }
      this.transceivers.push(tr)
      return tr
    }
    getTransceivers() {
      return this.transceivers
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0\r\n' }
    }
    async createAnswer() {
      return { type: 'answer', sdp: 'v=0\r\n' }
    }
    async setLocalDescription(d: RTCSessionDescriptionInit) {
      this.localDescription = d
      if (d.type === 'offer') this.signalingState = 'have-local-offer'
      else this.connect()
    }
    async setRemoteDescription(d: RTCSessionDescriptionInit) {
      if (d.type === 'offer') {
        this.addTransceiver('video')
        this.addTransceiver('audio')
      } else this.connect()
    }
    connect() {
      this.signalingState = 'stable'
      this.connectionState = 'connected'
      this.onconnectionstatechange?.()
    }
  }
  function stub(key: string, value: unknown) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    restore.push(() => {
      if (before) Object.defineProperty(globalThis, key, before)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const capture = async (params: MediaStreamConstraints) => {
    const stream = new Stream([
      ...(params.audio ? [new Track('audio')] : []),
      ...(params.video ? [new Track('video')] : []),
    ])
    streams.push(stream)
    return stream
  }
  stub('navigator', { mediaDevices: { getUserMedia: capture, getDisplayMedia: capture } })
  stub('RTCPeerConnection', Connection)
  stub('MediaStream', Stream)
  t.after(() => {
    rooms.forEach((r) => r.dispose())
    restore.forEach((f) => f())
  })
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const options = new Map<string, CallOptions>()
  for (const me of ids) {
    const o: CallOptions = {
      groupCalls: true,
      me,
      room: 'support',
      peers: ids.filter((id) => id !== me).map((id) => ({ id, name: id })),
      iceServers: [],
      getIceServers: async () => {
        relays.push(me)
        return [{ urls: 'stun:example.invalid' }]
      },
      send: async (to, payload) => {
        messages.push({ from: me, to, payload })
      },
    }
    options.set(me, o)
    rooms.set(
      me,
      new CallSession(
        () => o,
        (v) => view.set(me, v),
      ),
    )
  }
  const deliver = async () => {
    for (let i = 0; i < 100; i++) {
      await new Promise<void>((r) => setImmediate(r))
      const m = messages.shift()
      if (!m) return
      await rooms.get(m.to)!.receive(m.from, m.payload)
    }
    assert.fail('Message loop')
  }
  return {
    rooms,
    a: rooms.get('a')!,
    b: rooms.get('b')!,
    c: rooms.get('c')!,
    view,
    streams,
    messages,
    relays,
    pcs,
    deliver,
    options,
  }
}
test('explicit acceptance gates microphone, camera, relay and peer connection setup', async (t) => {
  const { a, b, messages, view, streams, relays, pcs, deliver } = setup(t)
  await a.start(['b'], true)
  const invite = messages[0].payload
  await deliver()
  assert.equal(view.get('b')?.phase, 'incoming')
  assert.equal(streams.length, 1)
  assert.equal(pcs.length, 0)
  assert.deepEqual(relays, ['a'])
  await b.receive('a', JSON.stringify({ ...JSON.parse(invite), type: 'offer', sdp: 'unrequested' }))
  assert.equal(pcs.length, 0)
  b.end()
  await deliver()
  assert.equal(view.get('a')?.phase, 'idle')
  assert.ok(streams[0].tracks.every((t) => t.stopped))
  await b.receive('a', invite)
  assert.equal(view.get('b')?.phase, 'idle')
})
test('small groups connect only accepted peers, share screen on demand and stop on departure', async (t) => {
  const { a, b, c, view, streams, pcs, relays, deliver } = setup(t)
  await a.start(['b', 'c'], false)
  await deliver()
  await b.accept(false)
  await deliver()
  assert.equal(pcs.length, 2)
  assert.equal(view.get('c')?.phase, 'incoming')
  assert.deepEqual(relays, ['a', 'b'])
  await c.accept(true)
  await deliver()
  assert.equal(pcs.length, 6)
  assert.equal(
    pcs.every((p) => p.connectionState === 'connected'),
    true,
  )
  assert.equal(
    pcs.every((p) => p.config.iceServers?.[0]?.urls === 'stun:example.invalid'),
    true,
  )
  assert.deepEqual(relays, ['a', 'b', 'c'])
  a.mute()
  assert.equal(streams[0].getAudioTracks()[0].enabled, false)
  const camera = streams[2].getVideoTracks()[0]
  await c.video('screen')
  assert.equal(camera.stopped, true)
  assert.equal(view.get('c')?.source, 'screen')
  const display = streams[3].getVideoTracks()[0]
  display.onended?.()
  assert.equal(display.stopped, true)
  assert.equal(view.get('c')?.source, undefined)
  b.end()
  await deliver()
  assert.equal(view.get('a')?.phase, 'live')
  assert.equal(view.get('c')?.remote.length, 1)
  a.end()
  await deliver()
  assert.equal(view.get('c')?.phase, 'idle')
  assert.ok(pcs.every((p) => p.connectionState === 'closed'))
  assert.ok(streams.every((s) => s.tracks.every((t) => t.stopped)))
})
test('foreign, oversized, expired or spoofed invitations fail before media access', async (t) => {
  const { a, view, streams, messages, relays } = setup(t)
  const invite = {
    v: 1,
    type: 'invite',
    room: 'support',
    members: ['b', 'a'],
    call: crypto.randomUUID(),
    video: true,
    at: Date.now(),
  }
  for (const delta of [
    { room: 'other' },
    { members: ['b', 'unknown', 'a'] },
    { members: ['b', 'b', 'a'] },
    { at: Date.now() - 46000 },
    { members: ['c', 'a'] },
    { at: Date.now() + 30000 },
  ]) {
    await a.receive('b', JSON.stringify({ ...invite, ...delta }))
  }
  await a.receive('unknown', JSON.stringify(invite))
  await a.receive('b', 'x'.repeat(61000))
  await a.start(['b', 'c', 'd', 'e', 'f', 'g'], true)
  assert.equal(view.size, 0)
  assert.equal(streams.length, 0)
  assert.equal(messages.length, 0)
  assert.equal(relays.length, 0)
})
test('late media after disposal is immediately stopped and membership removal ends a call', async (t) => {
  const { a, b, streams, options, relays, deliver, messages } = setup(t)
  options.get('a')!.getIceServers = undefined
  await a.start(['b'], false)
  await deliver()
  const joining = b.accept(true)
  b.dispose()
  await joining
  assert.equal(
    streams[1].tracks.every((t) => t.stopped),
    true,
  )
  assert.deepEqual(relays, [])
  assert.equal(
    messages.some((m) => JSON.parse(m.payload).type === 'join'),
    false,
  )
  options.get('a')!.peers = []
  a.checkPeers()
  assert.ok(streams[0].tracks.every((t) => t.stopped))
})
test('free and missing entitlements deny group dialing and pickup before media access', async (t) => {
  const { a, b, view, options, streams, deliver, messages } = setup(t)
  options.get('a')!.groupCalls = false
  await a.start(['b', 'c'], true)
  assert.equal(streams.length, 0)
  assert.equal(messages.length, 0)
  options.get('a')!.groupCalls = true
  delete options.get('b')!.groupCalls
  await a.start(['b', 'c'], false)
  await deliver()
  await b.accept(true)
  assert.equal(streams.length, 1)
  assert.notEqual(view.get('b')?.phase, 'incoming')
  options.get('a')!.groupCalls = false
  a.checkPeers()
  assert.equal(view.get('a')?.phase, 'idle')
  assert.ok(streams[0].tracks.every((t) => t.stopped))
  await a.start(['b'], false)
  await deliver()
  assert.equal(view.get('b')?.phase, 'incoming')
})
test('a paid six-device call establishes all fifteen peer pairs without control', async (t) => {
  const { a, rooms, view, deliver, pcs } = setup(t)
  const guests = ['b', 'c', 'd', 'e', 'f']
  await a.start(guests, true)
  await deliver()
  for (const id of guests) {
    await rooms.get(id)!.accept(false)
    await deliver()
  }
  assert.equal(pcs.length, 30)
  for (const id of ['a', ...guests]) {
    assert.equal(view.get(id)?.phase, 'live')
    assert.equal(view.get(id)?.remote.length, 5)
    assert.equal(view.get(id)?.assistance, undefined)
  }
})

test('desktop host and second desktop negotiate with an explicitly joined phone', async (t) => {
  const { phoneCalls } = await import('../src/mobile/calls')
  const { encodeSignal, general } = await import('../src/ui/chatRooms')
  const { a, b, options, view, deliver } = setup(t)
  const state: import('../src/team/chatTypes').ChatState = {
    me: 'c',
    mode: 'cloud',
    department: 'general',
    enabled: true,
    calls: true,
    groupCalls: true,
    retention: 7,
    peers: ['a', 'b'].map((id) => ({ id, name: id, online: true })),
    messages: [],
    iceServers: [],
  }
  const phone = phoneCalls()
  for (const from of ['a', 'b']) {
    const opt = options.get(from)!,
      original = opt.send
    opt.room = 'general'
    opt.send = async (target, payload) => {
      if (target !== 'c') return original(target, payload)
      state.messages.push({
        id: crypto.randomUUID(),
        room: 'general',
        members: [from, target],
        from,
        target,
        signal: encodeSignal(payload, general),
        text: '',
        at: Date.now(),
      })
    }
  }
  const run = (input: unknown) =>
    phone.run(
      input,
      () => true,
      async (m) => {
        if (m.op === 'send') await (m.target === 'a' ? a : b).receive('c', m.signal!)
        return state
      },
    )
  await a.start(['b', 'c'], true)
  await deliver()
  await b.accept(false)
  await deliver()
  const people = await run({ op: 'people' })
  assert.ok('incoming' in people)
  const call = people.incoming?.call
  assert.ok(call)
  await run({ op: 'accept', peer: 'a', call })
  await deliver()
  const joined = await run({ op: 'poll', call })
  assert.deepEqual(joined?.members, ['a', 'b', 'c'])
  assert.deepEqual(Object.keys(joined!.offers!).sort(), ['a', 'b'])
  for (const peer of ['a', 'b']) await run({ op: 'answer', peer, call, sdp: 'v=0\r\n' })
  for (const peer of ['a', 'b']) assert.equal(view.get(peer)?.phase, 'live')
  await run({ op: 'leave', call })
  await deliver()
  assert.equal(view.get('a')?.remote.length, 1)
})
