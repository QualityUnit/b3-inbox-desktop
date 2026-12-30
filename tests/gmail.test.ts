import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { authorizeGmail, Gmail } from '../src/connectors/gmail'

process.env.GMAIL_CLIENT_ID = 'test-client-id'
process.env.GMAIL_CLIENT_SECRET = 'test-client-secret'
const email = 'support@example.test'
const token = 'test-refresh'
const realFetch = globalThis.fetch

test('desktop sign-in validates state, uses loopback PKCE and requests only gmail.modify', async (t) => {
  let challenge = ''
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('token')) {
      const params = init.body as URLSearchParams
      assert.ok(!params.has('client_secret'))
      assert.equal(params.get('code'), 'test-code')
      assert.equal(
        createHash('sha256').update(params.get('code_verifier')!).digest('base64url'),
        challenge,
      )
      return Response.json({ access_token: 'access', refresh_token: token })
    }
    assert.ok(url.endsWith('/profile'))
    return Response.json({ emailAddress: email })
  })
  const grant = await authorizeGmail(async (url) => {
    const auth = new URL(url)
    assert.equal(auth.origin, 'https://accounts.google.com')
    const params = auth.searchParams
    assert.equal(params.get('scope'), 'https://www.googleapis.com/auth/gmail.modify')
    assert.equal(params.get('code_challenge_method'), 'S256')
    assert.ok(!params.has('client_secret'))
    challenge = params.get('code_challenge')!
    const callback = new URL(params.get('redirect_uri')!)
    assert.equal(callback.hostname, '127.0.0.1')
    callback.searchParams.set('code', 'test-code')
    callback.searchParams.set('state', 'wrong')
    assert.equal((await realFetch(callback)).status, 403)
    callback.searchParams.set('state', params.get('state')!)
    await realFetch(callback)
  })
  assert.deepEqual(grant, { email, refreshToken: token })
})

function mockGmail(t: TestContext) {
  const thread = {
    id: 'th1',
    historyId: '1234',
    messages: [
      {
        id: 'mail1',
        labelIds: ['INBOX', 'Label_1'],
        internalDate: '1742244444444',
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'From', value: 'Jane <jane@example.test>' },
            { name: 'Message-ID', value: '<mid@example.test>' },
            { name: 'Cc', value: 'thirdparty@example.test' },
            { name: 'Subject', value: 'Offer' },
          ],
          body: { data: Buffer.from('Question').toString('base64url') },
        },
      },
    ],
  }
  const writes: {
    url: string
    raw?: string
    threadId?: string
    removeLabelIds?: string[]
  }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/token')) {
      assert.ok(!(init.body as URLSearchParams).has('client_secret'))
      return Response.json({ access_token: 'access', expires_in: 3600 })
    }
    if (url.endsWith('/profile')) return Response.json({ emailAddress: email })
    if (init.method === 'POST') {
      writes.push({ url, ...JSON.parse(String(init.body)) })
      if (url.endsWith('/modify'))
        return Response.json({
          id: 'th1',
          messages: [{ labelIds: ['Label_1'] }],
        })
      return Response.json({ id: 'response', threadId: 'th1' })
    }
    if (url.includes('/threads?')) {
      assert.deepEqual(new URL(url).searchParams.getAll('labelIds'), ['INBOX', 'Label_1'])
      return Response.json({ threads: [{ id: 'th1' }] })
    }
    assert.ok(url.endsWith('/threads/th1?format=full'))
    return Response.json(thread)
  })
  return { thread, writes, client: new Gmail(email, token) }
}

test('replies keep thread, message headers and exactly one recipient', async (t) => {
  const { client, writes } = mockGmail(t)
  const [ticket] = await client.list('Label_1')
  assert.equal(ticket.messages[0].text, 'Question')
  await client.act(ticket, 'send', 'Thank you!')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].threadId, 'th1')
  const mail = Buffer.from(writes[0].raw!, 'base64url').toString()
  assert.match(mail, /To: jane@example.test\r\n/)
  assert.match(mail, /In-Reply-To: <mid@example.test>/)
  assert.match(mail, /References: <mid@example.test>/)
  assert.ok(!mail.includes('thirdparty'))
  assert.equal(Buffer.from(mail.split('\r\n\r\n')[1], 'base64').toString(), 'Thank you!')
})

test('rejects account mismatches, stale history, ambiguous replies and header injection', async (t) => {
  const { client, thread, writes } = mockGmail(t)
  await assert.rejects(new Gmail('other@example.test', token).list('Label_1'), /mismatch/)
  const [ticket] = await client.list('Label_1')
  thread.historyId = '1235'
  await assert.rejects(client.act(ticket, 'resolve', ''), /changed/)
  thread.messages[0].payload.headers.push({
    name: 'Reply-To',
    value: 'different@example.test',
  })
  const [newTicket] = await client.list('Label_1')
  await assert.rejects(client.act(newTicket, 'send', 'Hi'), /Gmail/)
  thread.messages[0].payload.headers.pop()
  thread.messages[0].payload.headers[3].value = 'Offer\r\nBcc: other@example.test'
  const [unsafe] = await client.list('Label_1')
  await assert.rejects(client.act(unsafe, 'send', 'Hi'), /Gmail/)
  assert.equal(writes.length, 0)
})

test('resolve removes only the INBOX label', async (t) => {
  const { client, writes } = mockGmail(t)
  const [ticket] = await client.list('Label_1')
  await client.act(ticket, 'resolve', '')
  assert.deepEqual(writes, [
    {
      url: 'https://gmail.googleapis.com/gmail/v1/users/me/threads/th1/modify',
      removeLabelIds: ['INBOX'],
    },
  ])
})

test('Google client-secret requirement is reported without exposing provider diagnostics', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    assert.ok(!(init.body as URLSearchParams).has('client_secret'))
    return Response.json(
      { error: 'invalid_request', error_description: 'client_secret is missing. private-diagnostics' },
      { status: 400 },
    )
  })
  await assert.rejects(
    authorizeGmail(async (url) => {
      const params = new URL(url).searchParams
      const callback = new URL(params.get('redirect_uri')!)
      callback.searchParams.set('state', params.get('state')!)
      callback.searchParams.set('code', 'fake')
      await realFetch(callback)
    }),
    (error: Error) => {
      assert.match(error.message, /additional app configuration/)
      assert.doesNotMatch(error.message, /private-diagnostics|client_secret/)
      return true
    },
  )
})

test('hosted account uses a fixed no-redirect broker only for grants and renewal, never old credentials', async (t) => {
  const { hostedGmailId } = await import('../src/connectors/gmail')
  const old = process.env.GMAIL_CLIENT_ID
  process.env.GMAIL_CLIENT_ID = hostedGmailId
  t.after(() => {
    process.env.GMAIL_CLIENT_ID = old
  })
  const grants: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/')) {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer access')
      return Response.json(url.endsWith('/profile') ? { emailAddress: email } : { threads: [] })
    }
    assert.equal(url, 'https://auth.b3inbox.com/v1/google/token')
    const body = JSON.parse(String(init.body))
    assert.equal(body.client_id, hostedGmailId)
    assert.ok(!body.client_secret)
    if (body.grant_type === 'refresh_token') assert.equal(body.refresh_token, token)
    grants.push(body.grant_type)
    return Response.json({
      scope: 'https://www.googleapis.com/auth/gmail.modify',
      access_token: 'access',
      refresh_token: token,
      expires_in: 3600,
    })
  })
  await assert.rejects(new Gmail(email, token).testConnection(''), /Registration changed/)
  assert.equal(grants.length, 0)
  const auth = await authorizeGmail(async (url) => {
    const p = new URL(url).searchParams
    const cb = new URL(p.get('redirect_uri')!)
    cb.searchParams.set('state', p.get('state')!)
    cb.searchParams.set('code', 'fake')
    await realFetch(cb)
  })
  await new Gmail(email, auth.refreshToken).testConnection('')
  assert.deepEqual(grants, ['authorization_code', 'refresh_token'])
})

test('private Gmail exchanges only with Google, rejects broker refresh tokens locally', async (t) => {
  const { configurePrivateGmail, hostedGmailId } = await import('../src/connectors/gmail')
  const local = (client_id: string) =>
    JSON.stringify({ installed: { client_id, client_secret: 'fixture_only' } })
  assert.throws(() => configurePrivateGmail(local(hostedGmailId)))
  configurePrivateGmail(local('customer.apps.googleusercontent.com'))
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls++
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    assert.equal(init.redirect, 'error')
    const body = init.body as URLSearchParams
    assert.equal(body.get('client_secret'), 'fixture_only')
    assert.equal(body.get('client_id'), 'customer.apps.googleusercontent.com')
    return Response.json({}, { status: 400 })
  })
  await assert.rejects(new Gmail(email, 'b3:google:v1:test').list('Support'), /Reconnect Gmail/)
  assert.equal(calls, 0)
  await assert.rejects(new Gmail(email, token).list('Support'))
  assert.equal(calls, 1)
})
