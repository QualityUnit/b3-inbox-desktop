import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { HelpScout } from '../src/connectors/helpscout'

const key = JSON.stringify({ clientId: 'demo-id', clientSecret: 'demo-secret' })
function setup(t: TestContext, mailboxId: number) {
  const desk = new HelpScout('https://' + mailboxId + '.helpscout.com', key)
  const item = {
    id: 71,
    mailboxId,
    state: 'published',
    status: 'active',
    type: 'email',
    createdAt: '2026-01-01T10:00:00Z',
    primaryCustomer: { id: 5 },
  }
  const customer = {
    id: 1,
    type: 'customer',
    state: 'published',
    createdAt: item.createdAt,
    body: '<p>Question</p>',
    createdBy: { type: 'customer', id: 5 },
  }
  const note = {
    id: 2,
    type: 'note',
    state: 'published',
    createdAt: '2026-01-01T10:01:00Z',
    body: 'Private',
  }
  const state = { item, customer, note, auth: 0, mailboxId, writes: [] as object[], lost: false }
  t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    const url = new URL(input)
    assert.equal(url.origin, 'https://api.helpscout.net')
    assert.equal(options.redirect, 'error')
    assert.equal(input.includes('secret'), false)
    if (url.pathname === '/v2/oauth2/token') {
      assert.equal(options.method, 'POST')
      assert.deepEqual(Object.fromEntries(options.body as URLSearchParams), {
        client_id: 'demo-id',
        client_secret: 'demo-secret',
        grant_type: 'client_credentials',
      })
      state.auth++
      return Response.json({ access_token: 'access', expires_in: 3600 })
    }
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer access')
    if (url.pathname === '/v2/mailboxes/' + mailboxId) return Response.json({ id: state.mailboxId })
    if (url.pathname === '/v3/conversations') {
      assert.equal(url.searchParams.get('inboxId'), String(mailboxId))
      return Response.json({
        _embedded: { conversations: [item, { ...item, id: 99, mailboxId: 1000 }] },
      })
    }
    if (url.pathname === '/v2/conversations/71/threads') {
      return Response.json({
        _embedded: { threads: [url.searchParams.get('page') === '1' ? note : customer] },
        page: { totalPages: 2, totalElements: 2 },
      })
    }
    if (!options.method) {
      assert.equal(url.pathname, '/v2/conversations/71')
      return Response.json(item)
    }
    state.writes.push({
      path: url.pathname,
      method: options.method,
      body: JSON.parse(String(options.body)),
    })
    if (state.lost) throw Error('sensitive detail')
    return new Response(null, { status: options.method === 'PATCH' ? 204 : 201 })
  })
  return { desk, state }
}
test('Help Scout binds a mailbox and pages published emails, skipping new drafts or customer changes', async (t) => {
  const { desk, state } = setup(t, 10)
  await desk.testConnection('')
  await assert.rejects(desk.testConnection('10'), /blank/)
  const [ticket] = await desk.list('')
  assert.deepEqual(
    ticket.messages.map((m) => [m.role, m.text]),
    [
      ['customer', 'Question'],
      ['note', 'Private'],
    ],
  )
  assert.equal(ticket.department, '10')
  assert.equal(await desk.isCurrent(ticket), true)
  state.note.state = 'draft'
  assert.equal(await desk.isCurrent(ticket), false)
  state.note.state = 'published'
  state.customer.createdBy.id = 9
  await assert.rejects(desk.act(ticket, 'send', 'Hello'), /changed/)
  state.mailboxId = 88
  await assert.rejects(desk.testConnection(''), /mailbox/)
  assert.equal(state.auth, 1)
  assert.equal(state.writes.length, 0)
})
for (const action of ['send', 'resolve'] as const) {
  test('Help Scout ' + action + ' runs once with the approved recipient or no message', async (t) => {
    const { desk, state } = setup(t, action === 'send' ? 11 : 12)
    const [item] = await desk.list('')
    const results = await Promise.allSettled([
      desk.act(item, action, 'Hi'),
      desk.act(item, action, 'Hi'),
    ])
    assert.deepEqual(
      results.map((r) => r.status),
      ['fulfilled', 'rejected'],
    )
    assert.deepEqual(state.writes, [
      action === 'send'
        ? {
            path: '/v2/conversations/71/reply',
            method: 'POST',
            body: { customer: { id: 5 }, text: 'Hi', draft: false },
          }
        : {
            path: '/v2/conversations/71',
            method: 'PATCH',
            body: { op: 'replace', path: '/status', value: 'closed' },
          },
    ])
  })
}
test('Help Scout rejects invalid IDs and avoids retries on ambiguous status', async (t) => {
  assert.throws(() => new HelpScout('123.helpscout.com.evil', key), /numeric/)
  assert.throws(
    () => new HelpScout('88', 'secret!'),
    /^Error: Enter the Help Scout app client ID and client secret\.$/,
  )
  const { desk, state } = setup(t, 13)
  const [item] = await desk.list('')
  state.lost = true
  await assert.rejects(
    desk.act(item, 'send', 'Hi'),
    /^Error: Help Scout request failed\. Check the conversation before retrying\.$/,
  )
  await assert.rejects(desk.act(item, 'send', 'Hi'), /already attempted/)
  assert.equal(state.writes.length, 1)
})
