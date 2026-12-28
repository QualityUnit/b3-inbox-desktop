import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Outlook, authorizeOutlook, renewOutlook } from '../src/connectors/outlook'
const email = 'agent@example.com',
  client = 'a61d1e4d-ee62-47ac-9ae0-c4af85b45875'
const grant = {
  email,
  client,
  id: 'person',
  access: 'access',
  refresh: 'refresh',
  expires: Date.now() + 3600000,
}
const customer = 'customer@example.com'
const to = (address: string) => ({ emailAddress: { address } })
const item = {
  id: 'a+/=',
  changeKey: 'first',
  conversationId: 'abc=',
  parentFolderId: 'inbox',
  subject: 'subject',
  sentDateTime: '2026-03-01T10:00:00Z',
  from: to(customer),
  replyTo: [] as ReturnType<typeof to>[],
  toRecipients: [to(email)],
  uniqueBody: { contentType: 'text', content: 'Question' },
  isDraft: false,
}
function fixture(t: TestContext) {
  const items = [structuredClone(item)]
  const calls: { path: string; body: any }[] = []
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const u = new URL(input),
      path = u.pathname.split('/me/')[1]
    assert.equal(u.origin, 'https://graph.microsoft.com')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer access')
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body))
      calls.push({ path, body })
      if (path.endsWith('/reply')) return new Response(null, { status: 202 })
      if (path.endsWith('/move'))
        return Response.json(
          { parentFolderId: 'archive', conversationId: item.conversationId },
          { status: 201 },
        )
    }
    if (path === 'mailFolders/inbox/messages') return Response.json({ value: [item, item] })
    if (path.startsWith('mailFolders/')) return Response.json({ id: path.split('/')[1] })
    assert.equal(path, 'messages')
    assert.equal(u.searchParams.get('$filter'), "conversationId eq 'abc='")
    return Response.json({ value: items })
  })
  return { items, calls, desk: new Outlook(email, JSON.stringify(grant)) }
}
test('Outlook reads a conversation once, replies to latest and archives inbox messages only', async (t) => {
  const { items, calls, desk } = fixture(t)
  items.unshift({
    ...item,
    id: 'old',
    parentFolderId: 'sentitems',
    from: to(email),
    toRecipients: [to(customer)],
    sentDateTime: '2026-02-01T10:00:00Z',
  })
  const tickets = await desk.list('')
  assert.equal(tickets.length, 1)
  const [ticket] = tickets
  assert.deepEqual(
    ticket.messages.map((m) => m.role),
    ['agent', 'customer'],
  )
  await desk.act(ticket, 'send', 'Plain <text>')
  assert.deepEqual(calls[0], {
    path: 'messages/a%2B%2F%3D/reply',
    body: { message: { body: { contentType: 'Text', content: 'Plain <text>' } } },
  })
  await desk.act(ticket, 'resolve', '')
  assert.deepEqual(calls[1], { path: 'messages/a%2B%2F%3D/move', body: { destinationId: 'archive' } })
  assert.equal(calls.length, 2)
})
test('Outlook refuses stale approvals, changed recipients, account mismatch, and answered threads', async (t) => {
  const { items, calls, desk } = fixture(t)
  assert.throws(() => new Outlook(customer, JSON.stringify(grant)), /Reconnect/)
  const [ticket] = await desk.list('')
  items[0].changeKey = 'second'
  assert.equal(await desk.isCurrent(ticket), false)
  await assert.rejects(desk.act(ticket, 'send', 'stale'), /changed/)
  items[0].replyTo = [to('other@example.com')]
  await assert.rejects(desk.act((await desk.list(''))[0], 'send', 'test'), /recipients/)
  items.push({
    ...item,
    id: 'reply',
    parentFolderId: 'sentitems',
    from: to(email),
    toRecipients: [to(customer)],
    sentDateTime: '2026-03-02T10:00:00Z',
  })
  assert.deepEqual(await desk.list(''), [])
  assert.equal(calls.length, 0)
})
test('Microsoft sign-in binds PKCE to loopback and checks the account after refresh', async (t) => {
  const previous = process.env.OUTLOOK_CLIENT_ID
  process.env.OUTLOOK_CLIENT_ID = client
  t.after(() => {
    if (previous === undefined) delete process.env.OUTLOOK_CLIENT_ID
    else process.env.OUTLOOK_CLIENT_ID = previous
  })
  const local = fetch
  let challenge = '',
    id = grant.id
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    if (input.startsWith('https://graph.microsoft.com/v1.0/me?'))
      return Response.json({ mail: email, id })
    assert.equal(input, 'https://login.microsoftonline.com/common/oauth2/v2.0/token')
    const p = init.body as URLSearchParams
    assert.ok(!p.has('client_secret'))
    if (p.has('code'))
      assert.equal(createHash('sha256').update(p.get('code_verifier')!).digest('base64url'), challenge)
    else assert.equal(p.get('refresh_token'), 'refresh')
    return Response.json({
      token_type: 'Bearer',
      expires_in: 3600,
      access_token: 'access',
      refresh_token: p.has('code') ? 'refresh' : 'rotated',
    })
  })
  const auth = await authorizeOutlook(async (url) => {
    const params = new URL(url).searchParams
    assert.equal(params.get('prompt'), 'select_account')
    challenge = params.get('code_challenge')!
    const cb = new URL(params.get('redirect_uri')!)
    assert.equal(cb.hostname, '127.0.0.1')
    cb.searchParams.set('code', 'fake')
    assert.equal((await local(cb)).status, 400)
    cb.searchParams.set('state', params.get('state')!)
    assert.equal((await local(cb)).status, 200)
  })
  assert.equal(auth.email, email)
  const expired = JSON.stringify({ ...JSON.parse(auth.refreshToken), expires: 0 })
  assert.equal(JSON.parse(await renewOutlook(email, expired)).refresh, 'rotated')
  id = 'different'
  await assert.rejects(renewOutlook(email, expired), /identity changed/)
})
