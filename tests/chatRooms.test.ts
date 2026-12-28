import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addressed,
  direct,
  encodeSignal,
  general,
  invitation,
  keyFor,
  organize,
  signalRoom,
  title,
} from '../src/ui/chatRooms'
import type { ChatMessage, ChatState } from '../src/team/chatTypes'
const peers = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase(), online: true }))
const me = 'a'
const message: ChatMessage = {
  id: 'one',
  from: 'b',
  text: 'Question',
  at: 10,
  room: 'support',
  members: [],
}
const group = { room: 'support', members: ['a', 'b'] }
const signal: ChatMessage = {
  ...message,
  ...group,
  target: me,
  signal: encodeSignal(
    JSON.stringify({
      v: 1,
      type: 'invite',
      room: 'support',
      call: 'token',
      members: ['b', 'a'],
      at: 100,
    }),
    group,
  ),
}
test('messages grouping preserves room privacy and suppresses duplicate deliveries and signals', () => {
  const state: ChatState = {
    me,
    peers,
    enabled: true,
    calls: true,
    mode: 'mesh',
    department: 'support',
    iceServers: [],
    retention: 5,
    messages: [
      message,
      message,
      { ...message, id: 'third', ...group },
      { ...message, id: 'second', members: ['b', 'a'], at: 2 },
      { ...message, id: 'wrong', members: ['b', 'c'] },
      { ...signal, id: 'signal' },
    ],
  }
  const { timeline, rooms, people } = organize(state, [], { room: 'ticket-ID', members: [] })
  assert.deepEqual(
    timeline.get(keyFor(message))?.map((m) => m.id),
    ['one'],
  )
  assert.deepEqual(
    timeline.get(keyFor(group))?.map((m) => m.id),
    ['second', 'third'],
  )
  assert.equal(timeline.size, 2)
  assert.equal(rooms.size, 6)
  assert.equal(title(direct(me, 'b'), people, me), 'B')
  assert.equal(title({ room: 'ticket-ID', members: [] }, people, me), 'Ticket ID')
  assert.equal(rooms.get(keyFor(general))?.room, 'general')
})
test('signal routing binds conversation membership even if the group and the channel share a name', () => {
  assert.ok(addressed(signal, group, me, peers))
  assert.deepEqual(signalRoom(signal, me, peers), group)
  assert.equal(invitation(signal, 101), 'token')
  assert.equal(invitation(signal, 50000), undefined)
  assert.equal(addressed(signal, message, me, peers), false)
  assert.equal(addressed(signal, { ...group, members: ['a', 'b', 'c'] }, me, peers), false)
  assert.equal(addressed(signal, group, 'c', peers), false)
  assert.equal(addressed(signal, group, me, []), false)
  assert.equal(addressed({ ...signal, signal: 'garbage' }, group, me, peers), false)
  const dm = direct(me, 'b')
  const call = { ...signal, ...dm, signal: encodeSignal(JSON.stringify({ room: 'direct' }), dm) }
  assert.ok(addressed(call, dm, me, peers))
  assert.equal(addressed(call, direct(me, 'c'), me, peers), false)
})
