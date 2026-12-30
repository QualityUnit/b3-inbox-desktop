import test from 'node:test'
import assert from 'node:assert/strict'
import { createDevice } from '../src/security'
import { OrganizationChat } from '../src/team/organizationChat'
import type { Trust } from '../src/team/trust'
import type { Organizations } from '../src/core/organizations'

test('only a current paid organization directory enables group calls', async (t) => {
  const keys = createDevice('Mac')
  let selected = 'test'
  const client = {
    view: () => ({ signedIn: true, selected, permissions: { desktop: true } }),
    chatCredential: async () => ({ token: 'test', expires: Date.now() + 60_000 }),
  }
  const trust = { keys, status: () => ({}) }
  const chat = new OrganizationChat(
    client as unknown as Organizations,
    'test',
    trust as unknown as Trust,
  )
  let result: Record<string, unknown> = {}
  const fetches = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ devices: [keys.device], ...result }),
  )
  await chat.refresh(true)
  assert.equal(chat.groupCalls, false)
  await assert.rejects(chat.chat({ op: 'publish', group: true }))
  result = { workspace: 'test', groupCallsUntil: Date.now() + 10000 }
  await Promise.all(Array.from({ length: 5 }, () => chat.refresh(true)))
  assert.equal(fetches.mock.callCount(), 2)
  assert.equal(chat.groupCalls, true)
  selected = 'other'
  assert.equal(chat.groupCalls, false)
  selected = 'test'
  result.workspace = 'other'
  await assert.rejects(chat.refresh(true))
  assert.equal(chat.groupCalls, false)
  result.workspace = 'test'
  result.groupCallsUntil = Date.now() - 1
  await chat.refresh(true)
  assert.equal(chat.groupCalls, false)
})
