import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { authorizeZendesk, renewZendesk } from '../src/connectors/zendeskOAuth'

test('Zendesk PKCE rejects a mismatched state, exchanges once and rotates the refresh token', async (t) => {
  const old = process.env.ZENDESK_CLIENT_ID
  process.env.ZENDESK_CLIENT_ID = 'public-id'
  t.after(() => {
    if (old === undefined) delete process.env.ZENDESK_CLIENT_ID
    else process.env.ZENDESK_CLIENT_ID = old
  })
  const host = 'https://company.zendesk.com'
  const local = globalThis.fetch
  let challenge = '',
    count = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, host + '/oauth/tokens')
    assert.equal(init.redirect, 'error')
    const data = JSON.parse(String(init.body))
    assert.equal(data.client_id, 'public-id')
    assert.ok(!data.client_secret)
    if (++count === 1) {
      assert.equal(data.grant_type, 'authorization_code')
      assert.equal(data.code, 'one-use')
      assert.equal(createHash('sha256').update(data.code_verifier).digest('base64url'), challenge)
    } else {
      assert.equal(data.grant_type, 'refresh_token')
      assert.equal(data.refresh_token, 'r1')
    }
    return Response.json({
      token_type: 'bearer',
      access_token: 'a' + count,
      refresh_token: 'r' + count,
      expires_in: 3600,
    })
  })
  await assert.rejects(
    authorizeZendesk(host + '.evil.example', async () => assert.fail()),
    /Zendesk/,
  )
  const auth = await authorizeZendesk(host, async (url) => {
    const request = new URL(url)
    assert.equal(request.origin, host)
    const params = request.searchParams
    challenge = params.get('code_challenge')!
    assert.equal(params.get('code_challenge_method'), 'S256')
    const callback = new URL(params.get('redirect_uri')!)
    assert.equal(callback.hostname, '127.0.0.1')
    callback.searchParams.set('code', 'one-use')
    assert.equal((await local(callback)).status, 400)
    callback.searchParams.set('state', params.get('state')!)
    assert.equal((await local(callback)).status, 200)
  })
  assert.equal(auth.access, 'a1')
  assert.equal(await renewZendesk(auth), auth)
  assert.equal((await renewZendesk({ ...auth, expires: 0 })).refresh, 'r2')
  assert.equal(count, 2)
})
