import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Jira } from '../src/connectors/jira'

const key = JSON.stringify({ email: 'agent@example.test', token: 'fake-token' })
const created = { epochMillis: 1700000000000 }
const customer = { accountId: 'user', displayName: 'Customer' }
const entry = { id: '8', body: 'Another detail', public: true, author: customer, created }
const safe = {
  id: '31',
  name: 'Resolve issue',
  hasScreen: false,
  to: { name: 'Resolved', statusCategory: { key: 'done' } },
}
let counter = 0
function setup(t: TestContext) {
  const host = 'https://test' + ++counter + '.atlassian.net'
  const state = {
    row: {
      serviceDeskId: '9',
      issueId: '1000',
      issueKey: 'HELP-1',
      reporter: customer,
      createdDate: created,
      currentStatus: { status: 'Open', statusCategory: 'NEW', statusDate: created },
      requestFieldValues: [
        { fieldId: 'summary', value: 'Example' },
        { fieldId: 'description', value: 'Help!' },
      ],
    },
    history: [
      entry,
      {
        ...entry,
        id: '9',
        public: false,
        body: 'Internal',
        author: { accountId: 'agent', displayName: 'Support' },
      },
    ],
    transitions: [safe] as unknown[],
    writes: [] as unknown[],
    fail: false,
    agent: true,
    comments: 0,
  }
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.origin, host)
    assert.equal(init.redirect, 'error')
    assert.equal(
      new Headers(init.headers).get('authorization'),
      'Basic ' + Buffer.from('agent@example.test:fake-token').toString('base64'),
    )
    const path = url.pathname
    if (init.method === 'POST') {
      state.writes.push([path, JSON.parse(String(init.body))])
      if (state.fail) throw Error('Network failed')
      return path.endsWith('transitions')
        ? new Response(null, { status: 204 })
        : Response.json({ id: '55', public: true }, { status: 201 })
    }
    if (path === '/rest/servicedeskapi/servicedesk/9/queue')
      return state.agent ? Response.json({ values: [] }) : new Response('no access', { status: 403 })
    if (path === '/rest/servicedeskapi/servicedesk/9')
      return Response.json({ id: '9', projectId: '991' })
    if (path === '/rest/api/3/search/jql') {
      assert.equal(
        url.searchParams.get('jql'),
        'project = 991 AND resolution IS EMPTY AND statusCategory != Done ORDER BY updated DESC',
      )
      return Response.json({ issues: [{ id: '1000' }, { id: '1000' }, { id: '1010' }] })
    }
    if (path === '/rest/servicedeskapi/request/1010') return new Response(null, { status: 404 })
    if (path === '/rest/servicedeskapi/request/1000') return Response.json(state.row)
    if (path === '/rest/api/3/issue/1000/transitions') {
      assert.equal(url.searchParams.get('expand'), 'transitions.fields')
      return Response.json({ transitions: state.transitions })
    }
    assert.equal(path, '/rest/servicedeskapi/request/1000/comment')
    assert.equal(url.searchParams.get('internal'), 'true')
    assert.equal(url.searchParams.get('public'), 'true')
    const start = Number(url.searchParams.get('start'))
    state.comments++
    return Response.json({
      start,
      values: state.history.slice(start, start + 1),
      isLastPage: start + 1 >= state.history.length,
    })
  })
  return { state, client: new Jira(host, key), host }
}

test('Jira requires an HTTPS tenant, API token, agent permissions and numeric service desk', async (t) => {
  const { client, state, host } = setup(t)
  for (const name of [
    'http://example.atlassian.net',
    'https://x@example.atlassian.net',
    host + ':123',
    host + '.invalid',
    host + '/path',
    'example.a.atlassian.net',
  ])
    assert.throws(() => new Jira(name, key))
  assert.throws(() => new Jira(host, '{}'))
  for (const id of ['', '9/queue', '0', '1.2', '99?x=y'])
    await assert.rejects(client.list(id), /numeric Jira/)
  state.agent = false
  await assert.rejects(client.list('9'), /403/)
  assert.equal(state.comments, 0)
})
test('Jira scopes requests, combines comment pages, separates notes and rejects stale writes', async (t) => {
  const { client, state } = setup(t)
  const rows = await client.list('9')
  assert.equal(rows.length, 1)
  const [item] = rows
  assert.equal(item.subject, 'Example')
  assert.equal(item.customer, 'Customer')
  assert.deepEqual(
    item.messages.map((m) => m.role),
    ['customer', 'customer', 'note'],
  )
  assert.equal(state.comments, 2)
  state.history[1] = { ...state.history[1], body: 'Edited note' }
  assert.equal(await client.isCurrent(item), false)
  await assert.rejects(client.act(item, 'send', 'Stale'), /changed/)
  state.history[1] = { ...state.history[1], public: true }
  assert.deepEqual(await client.list('9'), [])
  state.row.serviceDeskId = '11'
  const before = state.comments
  assert.deepEqual(await client.list('9'), [])
  assert.equal(state.comments, before)
  assert.deepEqual(state.writes, [])
})
test('Jira posts the approved public comment once across instances', async (t) => {
  const { client, state, host } = setup(t)
  const [item] = await client.list('9')
  await assert.rejects(client.act(item, 'send', ' '), /nonempty/)
  const results = await Promise.allSettled([
    client.act(item, 'send', 'Hello'),
    new Jira(host, key).act(item, 'send', 'Duplicate'),
  ])
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  assert.deepEqual(state.writes, [
    ['/rest/servicedeskapi/request/1000/comment', { body: 'Hello', public: true }],
  ])
})
test('Jira refuses ambiguous, destructive, unavailable and form-based transitions', async (t) => {
  const { client, state } = setup(t)
  const [item] = await client.list('9')
  for (const choices of [
    [],
    [safe, { ...safe, id: '41' }],
    [{ ...safe, name: 'Cancel' }],
    [{ ...safe, hasScreen: true }],
    [{ ...safe, isAvailable: false }],
    [{ ...safe, fields: { resolution: { required: true } } }],
    [{ ...safe, to: { name: 'Resolved', statusCategory: { key: 'new' } } }],
  ]) {
    state.transitions = choices
    await assert.rejects(client.act(item, 'resolve', 'Do not post'), /safe Resolve/)
  }
  assert.deepEqual(state.writes, [])
  state.transitions = [safe]
  await client.act(item, 'resolve', 'Do not post')
  assert.deepEqual(state.writes, [['/rest/api/3/issue/1000/transitions', { transition: { id: '31' } }]])
})
test('Jira blocks repeated pages and stops after uncertain delivery', async (t) => {
  const { client, state, host } = setup(t)
  state.history.push(entry)
  await assert.rejects(client.list('9'), /Repeated/)
  state.history.pop()
  const [item] = await client.list('9')
  state.fail = true
  await assert.rejects(client.act(item, 'send', 'Hello'), /Network/)
  await assert.rejects(new Jira(host, key).act(item, 'send', 'Hello'), /already attempted/)
  assert.equal(state.writes.length, 1)
})
test('Jira honors Retry-After across clients for the same host', async (t) => {
  const requests = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('private', { status: 429, headers: { 'retry-after': '90' } }),
  )
  for (let i = 0; i < 2; i++)
    await assert.rejects(new Jira('quota.atlassian.net', key).testConnection('9'), /rate limit/)
  assert.equal(requests.mock.callCount(), 1)
})
