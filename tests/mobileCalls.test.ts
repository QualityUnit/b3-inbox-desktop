import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { phoneCalls } from '../src/mobile/calls'
import type { ChatInput, ChatState } from '../src/team/chatTypes'
test('phone calls only route to a current team peer and expose no chat contents', async () => {
  const state: ChatState = {
    me: 'host',
    enabled: true,
    calls: true,
    mode: 'cloud',
    retention: 1,
    department: 'a',
    peers: [{ id: 'peer', name: 'A', online: true }],
    iceServers: [],
    messages: [],
  }
  const sent: string[] = []
  const bridge = phoneCalls()
  let valid = true
  const chat = async (m: ChatInput) => {
    if (m.op === 'send') {
      assert.equal(m.target, 'peer')
      sent.push(JSON.parse(m.signal!).type)
    }
    return state
  }
  const args = { peer: 'peer', call: randomUUID() }
  const run = (m: object) => bridge.run(m, () => valid, chat)
  const invite = { ...args, op: 'invite', video: false }
  const offer = { ...args, op: 'offer', sdp: 'v=0\r\n' }
  const poll = { ...args, op: 'poll' }
  const push = (type: string) =>
    state.messages.push({
      from: 'peer',
      id: randomUUID(),
      at: Date.now(),
      room: 'direct',
      target: 'host',
      members: ['peer', 'host'],
      text: 'private',
      signal: JSON.stringify({
        v: 1,
        type,
        call: args.call,
        at: Date.now(),
        room: 'direct',
        audience: ['peer', 'host'],
        sdp: 'v=0\r\n',
      }),
    })
  await assert.rejects(run({ ...invite, peer: 'other' }))
  await run(invite)
  await assert.rejects(run(offer))
  push('join')
  assert.deepEqual(await run(poll), { joined: true, answer: undefined })
  await run(offer)
  await assert.rejects(run(offer))
  push('answer')
  assert.deepEqual(await run(poll), { joined: true, answer: 'v=0\r\n' })
  valid = false
  await assert.rejects(run(poll))
  valid = true
  state.blockedCalls = true
  await assert.rejects(run(poll))
  state.blockedCalls = false
  await run({ ...args, op: 'leave' })
  assert.deepEqual(sent, ['invite', 'members', 'offer', 'leave'])
  await assert.rejects(run(poll))
})
import { Native } from '../src/mobile/native'
test('calls-only pairing requires desktop approval and checks revocation again after async work', async () => {
  let allowed = false,
    count = 0
  const phone = new Native(
    () => ({ accountId: 'a', items: [] }),
    async () => {
      throw Error()
    },
    undefined,
    undefined,
    {
      begin: async () => undefined,
      finish: async () => {},
      calling: () => allowed,
      calls: async () => {
        count++
        phone.revoke()
        return { peers: [] }
      },
    },
  )
  const link = await phone.pair('https://desktop.example')
  const q = JSON.parse(Buffer.from(link.split('#')[1], 'base64url').toString())
  const { token, code } = (await phone.request('/pair', { token: q.token })).data as {
    token: string
    code: string
  }
  const request = () => phone.request('/calls', { op: 'people' }, token)
  assert.equal((await request()).status, 403)
  phone.approve(code)
  assert.equal((await request()).status, 403)
  assert.equal(count, 0)
  allowed = true
  const listing = (await phone.request('/drafts', {}, token)).data as {
    calling: boolean
    items: unknown[]
  }
  assert.equal(listing.calling, true)
  assert.deepEqual(listing.items, [])
  assert.equal((await request()).status, 403)
  assert.equal(count, 1)
  assert.equal((await request()).status, 401)
})

function mesh() {
  const peers = ['host', 'one', 'two', 'three', 'four', 'five', 'six']
  const sides = peers.map((me) => {
    const state: ChatState = {
      me,
      enabled: true,
      calls: true,
      groupCalls: true,
      mode: 'cloud',
      retention: 1,
      department: 'a',
      peers: peers.map((id) => ({ id, name: id, online: true })),
      iceServers: [],
      messages: [],
    }
    const bridge = phoneCalls()
    const sent: { target: string; body: any }[] = []
    const run = (input: object): Promise<Record<string, unknown>> =>
      bridge.run(
        input,
        () => true,
        async (m) => {
          if (m.op === 'send') {
            const body = JSON.parse(m.signal!)
            sent.push({ target: m.target!, body })
            sides
              .find((side) => side.state.me === m.target)!
              .state.messages.push({ ...m, from: me, id: randomUUID(), at: Date.now() })
          }
          return state
        },
      )
    return { state, run, sent }
  })
  return sides
}
test('paid group hosts admit five late joins, remove departures and stop after downgrade', async () => {
  const [host, ...others] = mesh()
  const call = randomUUID()
  const invite = { op: 'invite', call, video: true, peers: others.slice(0, 5).map((s) => s.state.me) }
  const poll = { op: 'poll', call }
  host.state.groupCalls = false
  await assert.rejects(host.run(invite))
  host.state.groupCalls = true
  await assert.rejects(host.run({ ...invite, peers: [...invite.peers, 'six'] }))
  await assert.rejects(host.run({ ...invite, peers: ['one', 'one'] }))
  assert.equal(host.sent.length, 0)
  const members = ['host', ...invite.peers]
  assert.deepEqual(await host.run(invite), { members, me: 'host', iceServers: [] })
  for (let i = 0; i < 5; i++) {
    const phone = others[i]
    const accept = { op: 'accept', call, peer: 'host' }
    await assert.rejects(phone.run(accept))
    phone.state.groupCalls = false
    assert.equal((await phone.run({ op: 'people' }))?.incoming, undefined)
    phone.state.groupCalls = true
    assert.deepEqual((await phone.run({ op: 'people' }))?.incoming, {
      members,
      call,
      peer: 'host',
      video: true,
    })
    assert.deepEqual(await phone.run(accept), { members, me: phone.state.me, iceServers: [] })
    assert.deepEqual(await host.run(poll), { members: members.slice(0, i + 2), offers: {}, answers: {} })
  }
  await others[2].run({ op: 'leave', call })
  const updated = members.filter((id) => id !== 'three')
  assert.deepEqual((await host.run(poll))?.members, updated)
  assert.deepEqual((await others[0].run(poll))?.members, updated)
  assert.ok([host, ...others].every((s) => s.sent.every((packet) => packet.body.group === true)))
  host.state.groupCalls = false
  await assert.rejects(host.run(poll))
})
test('group SDP is routed only between admitted peers and according to original invitation order', async () => {
  const [host, a, b] = mesh()
  const call = randomUUID()
  const poll = { op: 'poll', call }
  const sdp = 'v=0\r\n'
  await host.run({ call, op: 'invite', video: false, peers: ['one', 'two'] })
  for (const peer of [b, a]) {
    await peer.run({ op: 'people' })
    await peer.run({ op: 'accept', call, peer: 'host' })
    await host.run(poll)
  }
  await a.run(poll)
  await a.run({ op: 'offer', call, peer: 'two', sdp })
  const saved = b.state.messages.filter((m) => JSON.parse(m.signal!).type === 'members')
  b.state.messages = b.state.messages.filter((m) => !saved.includes(m))
  assert.deepEqual((await b.run(poll))?.offers, {})
  await assert.rejects(b.run({ op: 'answer', peer: 'one', call, sdp }))
  b.state.messages.push(...saved)
  assert.deepEqual(await b.run(poll), {
    members: ['host', 'one', 'two'],
    offers: { one: sdp },
    answers: {},
  })
  await assert.rejects(b.run({ op: 'offer', peer: 'one', call, sdp }))
  await b.run({ op: 'answer', peer: 'one', call, sdp })
  assert.deepEqual((await a.run(poll))?.answers, { two: sdp })
  await host.run({ op: 'leave', call })
  assert.deepEqual(await b.run(poll), { ended: true })
})
test('declining prevents replay and revokes an unanswered group call', async () => {
  const [host, a, b] = mesh()
  const call = randomUUID()
  await host.run({ op: 'invite', call, video: false, peers: ['one', 'two'] })
  for (const side of [a, b]) {
    await side.run({ op: 'people' })
    await side.run({ op: 'decline', call, peer: 'host' })
    assert.equal((await side.run({ op: 'people' }))?.incoming, undefined)
  }
  assert.deepEqual(await host.run({ op: 'poll', call }), { ended: true })
})
test('mobile schedules only paid General meetings with current teammates and exposes only own schedule', async () => {
  const state: ChatState = {
    me: 'host',
    enabled: true,
    calls: true,
    mode: 'cloud',
    retention: 1,
    department: 'a',
    peers: [{ id: 'one', name: 'A', online: true }],
    iceServers: [],
    messages: [],
  }
  const bridge = phoneCalls()
  let scheduleAllowed = true
  const run = (input: object): Promise<Record<string, unknown>> =>
    bridge.run(
      input,
      () => true,
      async (m) => {
        if (m.op === 'send')
          state.messages.push({ ...m, from: state.me, id: randomUUID(), at: Date.now() })
        return state
      },
      scheduleAllowed,
    )
  const meeting = { at: Date.now() + 600000, guests: ['one'], video: false }
  const schedule = { op: 'schedule', ...meeting }
  await assert.rejects(run(schedule))
  state.groupCalls = true
  scheduleAllowed = false
  await assert.rejects(run(schedule))
  assert.equal((await run({ op: 'people' })).canSchedule, false)
  scheduleAllowed = true
  for (const extra of [
    { guests: ['host'] },
    { guests: ['one', 'one'] },
    { guests: ['other'] },
    { at: Date.now() },
    { at: Date.now() + 90000000 },
    { text: 'other' },
  ])
    await assert.rejects(run({ ...schedule, ...extra }))
  assert.equal(state.messages.length, 0)
  await run(schedule)
  const message = state.messages[0]
  assert.equal(message.room, 'general')
  assert.equal(message.text, 'Voice meeting · ' + new Date(meeting.at).toISOString())
  assert.deepEqual(message.meeting, meeting)
  state.messages.push({ ...message, from: 'other' }, { ...message, room: 'direct' })
  const people = await run({ op: 'people' })
  assert.equal(people.canSchedule, true)
  assert.equal(people.retention, 1)
  assert.deepEqual(people.upcoming, [meeting])
  state.groupCalls = false
  assert.deepEqual((await run({ op: 'people' })).upcoming, [])
})
