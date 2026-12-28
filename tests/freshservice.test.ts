import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Freshservice } from '../src/connectors/freshservice'

const base = 'https://example.freshservice.com'
const time = '2026-03-26T14:00:00Z'
const ticket = {
  id: 123,
  status: 2,
  source: 1,
  group_id: 12,
  created_at: time,
  updated_at: time,
  requester_id: 77,
  requester: { email: 'user@example.test' },
  description_text: 'Help!',
  subject: 'Question',
}
const reply = {
  id: 100,
  ticket_id: 123,
  incoming: true,
  private: false,
  source: 0,
  body_text: 'Additional details',
  created_at: time,
  updated_at: time,
}

let counter = 0
function desk(t: TestContext) {
  const host = 'https://desk' + counter++ + '.freshservice.com'
  const client = new Freshservice(host, 'api-key')
  const state = {
    row: { ...ticket },
    history: [{ ...reply }],
    writes: [] as unknown[],
    pages: [] as number[],
    fail: false,
  }
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.origin, host)
    assert.equal(init.redirect, 'error')
    assert.equal(
      new Headers(init.headers).get('authorization'),
      'Basic ' + Buffer.from('api-key:X').toString('base64'),
    )
    if (init.method === 'GET') {
      if (url.pathname === '/api/v2/tickets/filter') {
        assert.equal(url.searchParams.get('query'), '"status:2 AND group_id:12"')
        return Response.json({
          tickets: [
            ticket,
            ticket,
            { ...ticket, id: 124, group_id: 13 },
            { ...ticket, id: 125, status: 4 },
          ],
        })
      }
      if (url.pathname === '/api/v2/tickets/123') {
        assert.equal(url.searchParams.get('include'), 'requester')
        return Response.json({ ticket: state.row })
      }
      assert.equal(url.pathname, '/api/v2/tickets/123/conversations')
      const page = Number(url.searchParams.get('page'))
      const size = Number(url.searchParams.get('per_page'))
      state.pages.push(page)
      return Response.json({
        conversations: state.history.slice((page - 1) * size, page * size),
        meta: { count: state.history.length },
      })
    }
    state.writes.push([init.method, url.pathname, JSON.parse(String(init.body))])
    if (state.fail) throw Error('Network failed after write')
    if (init.method === 'POST')
      return Response.json({ conversation: { id: 42, ticket_id: 123 } }, { status: 201 })
    return Response.json({ ticket: { id: 123, status: 4 } })
  })
  return { client, state, host }
}

test('Freshservice rejects invalid credentials, host, group queries and ticket IDs before fetching', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('network called')
  })
  for (const host of [
    'http://example.freshservice.com',
    'https://user@example.freshservice.com',
    'freshservice.com',
    'example.freshservice.com.attacker.test',
    'foo.xyz.freshservice.com',
    'example.freshservice.com:80',
    base + '/x',
    base + '?q=x',
    base + '#x',
  ])
    assert.throws(() => new Freshservice(host, 'key'))
  assert.throws(() => new Freshservice(base, ' '))
  const client = new Freshservice('EXAMPLE.freshservice.com/', 'key')
  await assert.rejects(client.testConnection('1 OR status:3'))
  await assert.rejects(client.isCurrent({ source: 'freshservice', id: '../contacts' } as never))
  assert.equal(mock.mock.callCount(), 0)
})

test('Freshservice filters open tickets, scopes requests, pages notes and reuses matching cached rows', async (t) => {
  const { client, state, host } = desk(t)
  await client.testConnection('12')
  state.history = Array.from({ length: 101 }, (_, i) => ({
    ...reply,
    id: i + 1,
    incoming: false,
    private: i % 2 === 0,
    source: 2,
    body_text: 'Note',
  }))
  state.history.unshift({ ...reply, id: 200 })
  const rows = await client.list('12')
  assert.equal(rows.length, 1)
  const [item] = rows
  assert.equal(item.customer, 'user@example.test')
  assert.equal(item.department, '12')
  assert.equal(item.messages[0].text, 'Help!')
  assert.equal(item.messages.filter((m) => m.role === 'note').length, 101)
  assert.equal(item.messages.at(-1)?.role, 'customer')
  assert.deepEqual(state.pages, [1, 2])
  assert.equal((await client.list('12', new Map([[item.id, item]])))[0], item)
  assert.deepEqual(state.pages, [1, 2])
  state.history[1].body_text = 'Changed'
  assert.equal(await client.isCurrent(item), false)
  await assert.rejects(client.act(item, 'send', 'Stale reply'), /changed/)
  assert.deepEqual(state.writes, [])
})

test('Freshservice sends an escaped public reply once, rejects concurrent sends and does not resolve implicitly', async (t) => {
  const { client, state, host } = desk(t)
  const [item] = await client.list('12')
  await assert.rejects(client.act(item, 'send', ' '), /empty/)
  const results = await Promise.allSettled([
    client.act(item, 'send', '<script>&\r\nHello'),
    client.act(item, 'send', 'Duplicate'),
  ])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  assert.deepEqual(state.writes, [
    ['POST', '/api/v2/tickets/123/reply', { body: '&lt;script&gt;&amp;<br>Hello' }],
  ])
  await assert.rejects(client.act(item, 'send', 'Duplicate'), /already had a write attempt/)
  state.history.push({ ...reply, id: 101, incoming: false })
  assert.deepEqual(await client.list('12'), [])
  await assert.rejects(
    new Freshservice(host, 'api-key').act(item, 'send', 'Duplicate'),
    /already had a write attempt/,
  )
  assert.equal(state.writes.length, 1)
})

test('Freshservice resolves only the selected current ticket and rejects moved or closed tickets', async (t) => {
  const { client, state, host } = desk(t)
  const [item] = await client.list('12')
  state.row.group_id = 13
  await assert.rejects(client.act(item, 'resolve', ''), /changed/)
  state.row.group_id = 12
  state.row.status = 4
  assert.equal(await client.isCurrent(item), false)
  state.row.status = 2
  await client.act(item, 'resolve', 'Do not send this draft')
  assert.deepEqual(state.writes, [['PUT', '/api/v2/tickets/123', { status: 4 }]])
})

test('Freshservice rejects mixed histories and never retries a write with unknown delivery', async (t) => {
  const { client, state, host } = desk(t)
  state.history[0].ticket_id = 42
  await assert.rejects(client.list('12'), /Inconsistent/)
  state.history[0].ticket_id = 123
  const [item] = await client.list('12')
  state.fail = true
  await assert.rejects(client.act(item, 'send', 'Reply'), /Network/)
  assert.equal(state.writes.length, 1)
})

test('Freshservice respects account cooldown across connector instances without logging the response', async (t) => {
  const mock = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('private response', { status: 429, headers: { 'Retry-After': '120' } }),
  )
  for (let i = 0; i < 2; ++i) {
    const client = new Freshservice('quota.freshservice.com', 'secret')
    await assert.rejects(
      client.testConnection(''),
      /^Error: Freshservice rate limit reached\. Try again in \d+ seconds\.$/,
    )
  }
  assert.equal(mock.mock.callCount(), 1)
})
