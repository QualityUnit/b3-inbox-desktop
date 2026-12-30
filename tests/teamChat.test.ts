import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createAdmin, createDevice, issuePolicy, verifyPolicy } from '../src/security'
import { TeamChat, decodeChat, encodeChat } from '../src/team/chat'
import { ChatBuffer, page } from '../src/team/chatTransport'
import { Channel } from '../src/team/channel'
import type { Trust } from '../src/team/trust'
import type { Team } from '../src/team/client'
import type { ChatInput } from '../src/team/chatTypes'
const host = 'https://desk.example',
  department = 'Support',
  url = 'https://team.example',
  scope = JSON.stringify(['liveagent', host, department])
const enable: ChatInput = { op: 'settings', enabled: true, calls: true, retention: 7 }
const hooks = {
  current: () => true,
  ticket: (v: string) => v === 'ticket',
  download: async () => {},
  assist: async (_task: string, text: string) => text,
}
async function group(t: TestContext, managed = false) {
  const admin = createAdmin('Example')
  const devices = ['Alice', 'Bob', 'Zoe', 'Outside'].map(createDevice)
  const signed = await issuePolicy(admin, {
    members: devices.map(({ device }, i) => ({ device, departments: i === 3 ? [] : [scope] })),
    modes: ['cloud'],
    providers: ['codex'],
    allowExport: true,
    chatChannels: managed
      ? [{ scope, room: 'billing', members: devices.slice(0, 2).map((d) => d.device.id) }]
      : undefined,
  })
  const policy = await verifyPolicy(signed, admin.signingKey)
  const relay = new ChatBuffer()
  const requests: string[] = []
  const users = devices.map((keys) => {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const channel = new Channel(
      { keys, authorize: () => policy } as unknown as Trust,
      { mode: 'cloud' },
      'liveagent',
      url,
      host,
      department,
    )
    const team = {
      url,
      channel,
      mode: 'cloud',
      department,
      chat: async (input: { op: string }) => {
        requests.push(input.op)
        if (input.op === 'turn')
          return {
            iceServers: [
              { urls: 'turn:relay.example:443?transport=tcp', username: 'a', credential: 'temp' },
            ],
            expiresAt: Date.now() / 1000 + 600,
          }
        return relay.handle({ ...input, host, department }, host, department)
      },
    } as unknown as Team
    const room = new TeamChat(db)
    const run = (input: ChatInput = { op: 'poll' }) => room.run(team, input, hooks)
    return { db, room, run, channel, team, id: keys.device.id }
  })
  return { users, relay, requests }
}
test('signed public chat and private groups isolate membership, store only encrypted history and require opt in', async (t) => {
  const {
    users: [a, b, z, outside],
    requests,
  } = await group(t)
  assert.equal((await a.run()).enabled, false)
  assert.equal(requests.length, 0)
  await assert.rejects(outside.run(enable), /enrolled/)
  await a.run(enable)
  await b.run(enable)
  await z.run(enable)
  await a.run({ op: 'send', members: [], room: 'general', text: 'shared-message' })
  const privateRoom = {
    op: 'send' as const,
    members: [a.id, b.id],
    room: 'direct',
    text: 'confidential-message',
  }
  await a.run(privateRoom)
  const s = await b.run()
  assert.equal(s.messages.length, 2)
  const dm = s.messages.find((m) => m.text === privateRoom.text)!
  assert.equal(dm.from, a.id)
  assert.deepEqual(
    (await z.run()).messages.map((m) => m.text),
    ['shared-message'],
  )
  assert.equal(s.peers.length, 3)
  assert(!JSON.stringify(a.db.prepare('select * from chatHistory').all()).includes(privateRoom.text))
  assert.equal((await new TeamChat(b.db).run(b.team, { op: 'poll' }, hooks)).messages.length, 2)
  await assert.rejects(b.run({ ...privateRoom, parent: dm.id, members: [] }), /Thread/)
  await assert.rejects(b.run({ ...privateRoom, members: [b.id, outside.id] }), /members/)
  await assert.rejects(a.run({ ...privateRoom, ticket: 'blocked' }), /department/)
  await b.run({ ...privateRoom, parent: dm.id, text: 'thread reply' })
  assert.equal((await a.run()).messages.find((m) => m.parent === dm.id)?.text, 'thread reply')
  assert.equal((await b.run({ op: 'summary', ids: [dm.id] })).result, JSON.stringify([dm.text]))
  assert(!requests.includes('turn'))
  await b.run({ ...enable, enabled: false })
  assert.equal(b.db.prepare('select count(*) n from chatHistory').get()?.n, 0)
})
test('signal envelopes go to the requested participant, stay out of durable history and get relay credentials on demand only', async (t) => {
  const {
    users: [a, b, z],
    requests,
  } = await group(t)
  await a.run({ ...enable, relay: true })
  await b.run(enable)
  await z.run(enable)
  await a.run({
    op: 'send',
    room: 'general',
    members: [],
    text: '',
    target: b.id,
    signal: 'private-sdp',
  })
  assert.equal((await b.run()).messages[0].signal, 'private-sdp')
  assert.equal((await z.run()).messages.length, 0)
  assert.equal(b.db.prepare('select count(*) n from chatHistory').get()?.n, 0)
  assert.equal(requests.includes('turn'), false)
  assert.equal((await a.run({ op: 'ice' })).iceServers.length, 1)
  await a.run({ op: 'ice' })
  assert.equal(requests.filter((v) => v === 'turn').length, 1)
})
test('altered author, id, type, ciphertext or private recipients cannot change a chat envelope', async (t) => {
  const {
    users: [a, b, z],
  } = await group(t)
  const msg = {
    id: crypto.randomUUID(),
    room: 'r',
    from: a.id,
    members: [a.id, b.id],
    at: Date.now(),
    expires: Date.now() + 60000,
    text: 'demo',
  }
  const row = await encodeChat(a.channel, msg, 'message')
  assert.equal(await decodeChat(z.channel, row), undefined)
  await assert.rejects(encodeChat(a.channel, { ...msg, from: b.id }, 'message'))
  await assert.rejects(decodeChat(b.channel, { ...row, kind: 'presence' }))
  await assert.rejects(decodeChat(b.channel, { ...row, id: crypto.randomUUID() }))
  await assert.rejects(decodeChat(b.channel, { ...row, cipher: row.cipher.slice(0, -5) + 'xxxxx' }))
})
test('memory-only relay enforces scope, ciphertext, expiry and pull-only permissions', () => {
  const relay = new ChatBuffer()
  const event = {
    op: 'publish',
    host,
    department,
    id: crypto.randomUUID(),
    kind: 'message',
    cipher: 'b3.1.header.body.signature',
    ttl: 1,
  }
  assert.throws(() => relay.handle(event, host, 'other'))
  assert.throws(() => relay.handle(event, host, department, true))
  assert.throws(() => relay.handle({ ...event, cipher: 'hello' }, host, department))
  relay.handle(event, host, department)
  relay.handle(event, host, department)
  const poll = { op: 'poll', host, department, after: 0 }
  const r = page.parse(relay.handle(poll, host, department, true))
  assert.equal(r.items.length, 1)
  assert.equal(page.parse(relay.handle({ ...poll, after: r.cursor }, host, department)).items.length, 0)
})

test('managed channels require exact signed membership for messages and calls', async (t) => {
  const {
    users: [a, b, c],
  } = await group(t, true)
  const members = [a.id, b.id].sort()
  const channel = { room: 'billing', members }
  const state = await a.run(enable)
  assert.deepEqual(state.channels, [channel])
  await b.run(enable)
  assert.deepEqual((await c.run(enable)).channels, [])
  const send = { ...channel, op: 'send' as const, text: 'approved' }
  await a.run(send)
  assert.equal((await b.run()).messages[0].text, 'approved')
  assert.equal((await c.run()).messages.length, 0)
  await assert.rejects(a.run({ ...send, members: [] }), /Channel/)
  await assert.rejects(a.run({ ...send, members: [a.id, c.id] }), /Channel/)
  await assert.rejects(a.run({ ...send, room: 'another' }), /Channel/)
  await assert.rejects(
    a.run({ ...send, text: '', target: c.id, signal: JSON.stringify({ audience: members }) }),
    /Channel/,
  )
})

test('organization members enter encrypted chat without a helpdesk, setup or presence publication', async (t) => {
  const { Service } = await import('../src/core/service')
  const keys = createDevice('Member'),
    peer = createDevice('Colleague')
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let selected = 'company',
    managed = false
  const client = {
    view: () => ({ signedIn: true, selected, permissions: { desktop: true } }),
    chatCredential: async () => ({ token: 'test', expires: Date.now() + 60000 }),
  }
  const trust = { keys, status: () => ({ managed }), policy: () => undefined }
  const create = (organizationId: string) =>
    new Service(db, {
      organizationId,
      trust: trust as any,
      organizations: client as any,
      connect: () => {
        throw Error('Unexpected helpdesk access')
      },
      generate: async () => {
        throw Error('Unexpected AI access')
      },
      encrypt: (s) => s,
      decrypt: (s) => s,
    })
  const run = (service: InstanceType<typeof Service>, input: ChatInput = { op: 'poll' }) =>
    service.teamChat(
      input,
      () => false,
      async () => {},
    )
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, args: RequestInit) => {
    const { op, host, department } = JSON.parse(String(args.body))
    assert.equal(host, 'b3:organization-chat')
    assert.equal(department, 'general')
    requests.push(op)
    return Response.json(
      op === 'directory'
        ? { devices: [keys.device, peer.device] }
        : { items: [], cursor: 0, more: false },
    )
  })
  assert.equal((await run(create(''))).mode, 'offline')
  const chat = create('company')
  const state = await run(chat)
  assert.equal(state.enabled, true)
  assert.equal(state.organization, true)
  assert.equal(state.calls, false)
  assert.equal(state.blockedExport, true)
  assert.equal(state.peers.length, 2)
  assert.deepEqual(requests, ['directory', 'poll'])
  await run(chat, { ...enable, enabled: false, calls: false })
  assert.equal((await run(create('company'))).enabled, false)
  selected = 'other'
  await assert.rejects(run(chat))
  selected = 'company'
  managed = true
  assert.equal((await run(chat)).mode, 'offline')
  assert.deepEqual(requests, ['directory', 'poll', 'directory'])
})
test('a chat transport alone cannot enable paid group calls or scheduling', async (t) => {
  const {
    users: [a, b, c],
  } = await group(t)
  const state = await a.run(enable)
  assert.equal(state.groupCalls, false)
  const message = { op: 'send' as const, room: 'general', members: [], text: 'Meeting' }
  await assert.rejects(
    a.run({ ...message, meeting: { at: Date.now() + 60000, guests: [b.id, c.id], video: false } }),
    /paid organization/,
  )
  for (const signal of [
    { type: 'invite', members: [a.id, b.id, c.id] },
    { group: true, type: 'join' },
  ]) {
    await assert.rejects(
      a.run({ ...message, text: '', target: b.id, signal: JSON.stringify(signal) }),
      /paid organization/,
    )
  }
})
test('paid meeting time and guests round trip through encrypted organization chat', async (t) => {
  const { OrganizationChat } = await import('../src/team/organizationChat')
  const keys = createDevice('Host'),
    peer = createDevice('Guest')
  const devices = [keys.device, peer.device]
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const client = {
    view: () => ({ signedIn: true, selected: 'company', permissions: { desktop: true } }),
    chatCredential: async () => ({ token: 'test', expires: Date.now() + 60000 }),
  }
  const org = new OrganizationChat(client as any, 'company', { keys, status: () => ({}) } as any)
  const room = new TeamChat(db)
  const meeting = { at: Date.now() + 3600000, video: true, guests: [peer.device.id] }
  const published: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, args: RequestInit) => {
    const data = JSON.parse(String(args.body))
    if (data.op === 'directory')
      return Response.json({ devices, workspace: 'company', groupCallsUntil: Date.now() + 60000 })
    if (data.op === 'publish') published.push(data)
    return Response.json({ items: [], more: false, cursor: 1 })
  })
  await org.refresh(true)
  assert.equal((await room.run(org, enable, hooks)).groupCalls, true)
  const send = { op: 'send' as const, room: 'general', members: [], text: 'Private meeting', meeting }
  const state = await room.run(org, send, hooks)
  assert.deepEqual(state.messages.at(-1)?.meeting, meeting)
  assert.equal(published.length, 1)
  assert.equal(published[0].group, true)
  assert.ok(!JSON.stringify(published).includes('Private meeting'))
  assert.ok(!JSON.stringify(published).includes(String(meeting.at)))
  for (const invalid of [
    { at: Date.now() - 1 },
    { guests: [keys.device.id] },
    { at: Date.now() + 9 * 86400000 },
  ]) {
    await assert.rejects(room.run(org, { ...send, meeting: { ...meeting, ...invalid } }, hooks))
  }
  assert.equal(published.length, 1)
})
