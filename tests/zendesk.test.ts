import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Zendesk, zendeskOrigin } from '../src/connectors/zendesk'

const key = JSON.stringify({ email: 'agent@example.org', token: 'test-token' })
const row = {
  id: 71,
  status: 'open',
  requester_id: 4,
  subject: 'Question',
  group_id: 9,
  updated_at: '2026-01-02T10:00:00Z',
}
const customer = {
  id: 20,
  author_id: 4,
  public: true,
  created_at: row.updated_at,
  plain_body: 'Question',
  body: '<p>Question</p>',
}
const note = { ...customer, id: 21, public: false, plain_body: 'Private note' }
const agent = { ...customer, id: 22, author_id: 5, plain_body: 'Already answered' }
const users = [
  { id: 4, name: 'Example', role: 'end-user' },
  { id: 5, name: 'Agent', role: 'agent' },
]
function fixture(t: TestContext, tenant: string) {
  const host = 'https://' + tenant + '.zendesk.com'
  const state = {
    ticket: { ...row },
    comments: [customer, note],
    writes: [] as object[],
    count: 0,
    conflict: false,
    confirmed: true,
    timeout: false,
    repeated: false,
  }
  t.mock.method(globalThis, 'fetch', async (input: URL, opts: RequestInit) => {
    state.count++
    assert.equal(input.origin, host)
    assert.equal(opts.redirect, 'error')
    assert.ok(opts.signal)
    assert.equal(
      new Headers(opts.headers).get('authorization'),
      'Basic ' + Buffer.from('agent@example.org/token:test-token').toString('base64'),
    )
    const param = input.searchParams
    if (input.pathname === '/api/v2/groups/9.json') return Response.json({ group: { id: 9 } })
    if (input.pathname === '/api/v2/search.json') {
      assert.equal(param.get('sort_by'), 'updated_at')
      assert.equal(param.get('sort_order'), 'desc')
      const query = param.get('query')!
      assert.match(query, /^type:ticket status:(new|open) group:9$/)
      return Response.json({
        results: query.includes('open') ? [row, { ...row, group_id: 10, id: 1 }] : [],
      })
    }
    if (input.pathname === '/api/v2/tickets/71/comments.json') {
      assert.equal(param.get('include'), 'users')
      if (param.has('page[after]')) {
        assert.equal(param.get('page[after]'), 'next+token')
        return Response.json({
          comments: state.repeated ? [customer] : state.comments.slice(1),
          meta: { has_more: false },
          users,
        })
      }
      return Response.json({
        comments: state.comments.slice(0, 1),
        meta: { has_more: true, after_cursor: 'next+token' },
        links: { next: 'https://redirect.invalid/' },
        users,
      })
    }
    assert.equal(input.pathname, '/api/v2/tickets/71.json')
    if (opts.method !== 'PUT') return Response.json({ ticket: state.ticket })
    state.writes.push(JSON.parse(String(opts.body)))
    if (state.timeout) throw Error('private data')
    if (state.conflict) return Response.json({}, { status: 409 })
    return Response.json({
      ticket: { id: 71, status: 'solved' },
      audit: { ticket_id: 71, events: [{ type: 'Comment', public: state.confirmed }] },
    })
  })
  return { state, desk: new Zendesk(host, key) }
}

test('Zendesk credentials and origins are validated without disclosing secrets', async () => {
  assert.equal(zendeskOrigin('ACME-1.zendesk.com/'), 'https://acme-1.zendesk.com')
  for (const host of [
    'http://a.zendesk.com',
    'a.zendesk.com/path',
    'user@a.zendesk.com',
    'a.zendesk.com.evil',
    'a.zendesk.com:9000',
    'a.b.zendesk.com',
    'zendesk.com',
    'a.zendesk.com?key=x',
    '../a.zendesk.com',
  ])
    assert.throws(() => new Zendesk(host, key), /hostname/)
  for (const value of [
    'not json',
    JSON.stringify({ accessToken: ' ' }),
    JSON.stringify({ accessToken: 'secret', token: 'secret' }),
    JSON.stringify({ email: 'bad', token: 'secret' }),
  ])
    assert.throws(
      () => new Zendesk('a.zendesk.com', value),
      /^Error: Connect Zendesk or enter your agent email and API token\.$/,
    )
})

test('Zendesk reads authoritative group and full paged history, preserving private notes', async (t) => {
  const { desk, state } = fixture(t, 'read')
  await desk.testConnection('9')
  await assert.rejects(desk.list('9 status:solved'), /numeric/)
  const [ticket] = await desk.list('9')
  assert.equal(ticket.customer, 'Example')
  assert.equal(ticket.department, '9')
  assert.deepEqual(
    ticket.messages.map((m) => [m.role, m.text]),
    [
      ['customer', 'Question'],
      ['note', 'Private note'],
    ],
  )
  assert.equal(await desk.isCurrent(ticket), true)
  state.repeated = true
  await assert.rejects(desk.list('9'), /Repeated/)
  state.repeated = false
  state.comments.push(agent)
  assert.equal(await desk.isCurrent(ticket), false)
  assert.deepEqual(await desk.list('9'), [])
  await assert.rejects(desk.act(ticket, 'send', 'late'), /changed/)
  state.ticket.group_id = 6
  assert.deepEqual(await desk.list('9'), [])
  state.ticket.status = 'solved'
  assert.equal(await desk.isCurrent(ticket), false)
  assert.equal(state.writes.length, 0)
})

test('Zendesk serializes duplicate sends and only submits reviewed public text with a safe timestamp', async (t) => {
  const { desk, state } = fixture(t, 'send')
  const [ticket] = await desk.list('9')
  await assert.rejects(desk.act(ticket, 'send', '{{ticket.description}}'), /placeholders/)
  await assert.rejects(desk.act(ticket, 'send', '💡'.repeat(17000)), /64 KB/)
  const results = await Promise.allSettled([
    desk.act(ticket, 'send', 'Reviewed'),
    desk.act(ticket, 'send', 'Reviewed'),
  ])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  assert.deepEqual(state.writes, [
    {
      ticket: {
        safe_update: true,
        updated_stamp: row.updated_at,
        comment: { body: 'Reviewed', public: true },
      },
    },
  ])
  await assert.rejects(desk.act(ticket, 'send', 'again'), /already attempted/)
})

test('Zendesk resolve does not send a comment', async (t) => {
  const { desk, state } = fixture(t, 'resolve')
  const [ticket] = await desk.list('9')
  await desk.act(ticket, 'resolve', 'Do not send')
  assert.deepEqual(state.writes, [
    { ticket: { safe_update: true, updated_stamp: row.updated_at, status: 'solved' } },
  ])
})
for (const mode of ['conflict', 'timeout', 'unconfirmed']) {
  test('Zendesk never retries a ' + mode + ' write', async (t) => {
    const { desk, state } = fixture(t, mode)
    const [ticket] = await desk.list('9')
    state.conflict = mode === 'conflict'
    state.timeout = mode === 'timeout'
    state.confirmed = false
    await assert.rejects(
      desk.act(ticket, 'send', 'Reply'),
      mode === 'timeout' ? /request failed/ : mode === 'conflict' ? /changed/ : /did not confirm/,
    )
    await assert.rejects(desk.act(ticket, 'send', 'Reply'), /already attempted/)
    assert.equal(state.writes.length, 1)
  })
}

test('Zendesk uses bearer credentials and respects Retry-After within the affected account', async (t) => {
  let count = 0
  t.mock.method(globalThis, 'fetch', async (input: URL, opts: RequestInit) => {
    count++
    assert.equal(new Headers(opts.headers).get('authorization'), 'Bearer example')
    if (input.host === 'limited.zendesk.com')
      return new Response('private', { status: 429, headers: { 'Retry-After': '73' } })
    return Response.json({ results: [] })
  })
  const connect = (name: string) =>
    new Zendesk(name + '.zendesk.com', JSON.stringify({ accessToken: 'example' })).testConnection('')
  await assert.rejects(connect('limited'), /Retry in 73 seconds/)
  await assert.rejects(connect('limited'), /later/)
  await connect('other')
  assert.equal(count, 2)
})
