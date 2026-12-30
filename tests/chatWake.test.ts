import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { ChatWake } from '../src/team/wake'
import type { Team } from '../src/team/client'
import { setTimeout as wait } from 'node:timers/promises'

test('chat coalesces bursts, uses the current listener and silences stopped subscriptions', async () => {
  const socket = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, terminate() {} })
  let connections = 0,
    events = 0
  const wake = new ChatWake(() => {
    connections++
    return socket as unknown as WebSocket
  })
  const team = {
    mode: 'cloud',
    url: 'https://sync.b3inbox.com',
    chat: async () => ({
      endpoint: 'wss://1234567890.execute-api.eu-central-1.amazonaws.com/live',
      ticket: 'test.' + 'x'.repeat(43),
    }),
  } as unknown as Team
  await wake.watch(team, () => assert.fail())
  socket.emit('message', 'refresh')
  await wake.watch(team, () => events++)
  socket.emit('message', 'refresh')
  await wait(90)
  assert.equal(events, 1)
  assert.equal(connections, 1)
  socket.emit('message', 'refresh')
  wake.stop()
  await wait(90)
  assert.equal(events, 1)
  assert.equal(wake.live, false)
})
