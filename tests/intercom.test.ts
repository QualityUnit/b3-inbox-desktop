import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Intercom } from '../src/connectors/intercom'

function setup(t: TestContext, workspace: string) {
  const desk = new Intercom('https://' + workspace + '.intercom.com', 'fake-token')
  const customer = { id: 'a', type: 'user', name: 'Example' }
  const note = {
    id: '91',
    author: { type: 'admin', id: '8' },
    body: 'Internal',
    part_type: 'note',
    created_at: 1700000001,
  }
  const item = {
    id: '12',
    state: 'open',
    team_assignee_id: 3,
    created_at: 1700000000,
    updated_at: 1700000001,
    contacts: { contacts: [{ id: 'a' }] },
    source: { type: 'conversation', author: customer, body: 'Request' },
    conversation_parts: { conversation_parts: [note], total_count: 1 },
  }
  const state = { workspace, item, writes: [] as object[], lost: false }
  t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    const url = new URL(input)
    assert.equal(url.origin, 'https://api.intercom.io')
    assert.equal(options.redirect, 'error')
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer fake-token')
    if (url.pathname === '/me') return Response.json({ id: '8', app: { id_code: state.workspace } })
    if (url.pathname === '/conversations/search') {
      assert.equal(JSON.parse(String(options.body)).query.value[1].value, 3)
      return Response.json({ conversations: [item, { ...item, id: '99', team_assignee_id: 4 }] })
    }
    if (url.pathname === '/conversations/12') {
      assert.equal(url.searchParams.get('display_as'), 'plaintext')
      return Response.json(item)
    }
    assert.equal(options.method, 'POST')
    state.writes.push({ path: url.pathname, ...JSON.parse(String(options.body)) })
    if (state.lost) throw Error('private')
    return Response.json({ id: '12', state: 'closed' })
  })
  return { state, desk }
}
test('Intercom checks the workspace and numeric team, rejects stale or incomplete history', async (t) => {
  const { desk, state } = setup(t, 'example')
  await desk.testConnection('3')
  await assert.rejects(desk.list('admin'), /numeric/)
  const [item] = await desk.list('3')
  assert.deepEqual(
    item.messages.map((m) => m.role),
    ['customer', 'note'],
  )
  assert.equal(item.department, '3')
  assert.equal(await desk.isCurrent(item), true)
  state.item.conversation_parts.total_count++
  await assert.rejects(desk.isCurrent(item), /Incomplete/)
  state.item.conversation_parts.total_count--
  state.item.conversation_parts.conversation_parts[0].part_type = 'comment'
  assert.equal(await desk.isCurrent(item), false)
  await assert.rejects(desk.act(item, 'send', 'late'), /changed/)
  state.workspace = 'other'
  await assert.rejects(desk.testConnection('3'), /workspace/)
  assert.equal(state.writes.length, 0)
})
for (const action of ['send', 'resolve'] as const) {
  test('Intercom ' + action + ' uses confirmed admin and suppresses duplicate updates', async (t) => {
    const { desk, state } = setup(t, action)
    const [item] = await desk.list('3')
    const results = await Promise.allSettled([
      desk.act(item, action, 'Hello'),
      desk.act(item, action, 'Hello'),
    ])
    assert.deepEqual(
      results.map((r) => r.status),
      ['fulfilled', 'rejected'],
    )
    assert.deepEqual(state.writes, [
      action === 'send'
        ? {
            path: '/conversations/12/reply',
            type: 'admin',
            admin_id: '8',
            body: 'Hello',
            message_type: 'comment',
          }
        : { path: '/conversations/12/parts', type: 'admin', admin_id: '8', message_type: 'close' },
    ])
  })
}
test('Intercom never repeats a lost write or surfaces credentials', async (t) => {
  assert.throws(() => new Intercom('bad.intercom.com.evil', 'fake-token'), /workspace/)
  const { desk, state } = setup(t, 'lost')
  const [item] = await desk.list('3')
  state.lost = true
  await assert.rejects(
    desk.act(item, 'send', 'Hello'),
    /^Error: Intercom request failed\. Check the conversation before retrying\.$/,
  )
  await assert.rejects(desk.act(item, 'send', 'Hello'), /already attempted/)
  assert.equal(state.writes.length, 1)
})
