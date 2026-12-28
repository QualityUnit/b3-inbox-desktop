import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { authorizeLiveAgent, renew } from '../src/connectors/liveOAuth'
test('LiveAgent uses loopback PKCE, rejects mismatched callbacks and rotates refresh tokens', async (t) => {
  const host = 'https://desk.example'
  const original = globalThis.fetch
  let challenge = ''
  t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    const { pathname, origin } = new URL(input)
    assert.equal(origin, host)
    assert.equal(options.redirect, 'error')
    if (pathname.endsWith('resource'))
      return Response.json({ resource: host + '/api/mcp', authorization_servers: [host] })
    if (pathname.endsWith('server'))
      return Response.json({
        issuer: host,
        registration_endpoint: host + '/register',
        authorization_endpoint: host + '/authorize',
        token_endpoint: host + '/token',
        code_challenge_methods_supported: ['S256'],
      })
    if (pathname === '/register') return Response.json({ client_id: 'test-client' })
    assert.equal(pathname, '/token')
    const body = options.body as URLSearchParams
    if (body.get('grant_type') === 'authorization_code') {
      assert.equal(
        createHash('sha256').update(body.get('code_verifier')!).digest('base64url'),
        challenge,
      )
      assert.equal(body.get('code'), 'good')
      return Response.json({
        token_type: 'Bearer',
        access_token: 'first',
        refresh_token: 'rotate',
        expires_in: 30,
      })
    }
    assert.equal(body.get('refresh_token'), 'rotate')
    return Response.json({ token_type: 'Bearer', access_token: 'second', refresh_token: 'rotated' })
  })
  const grant = await authorizeLiveAgent(host, async (link) => {
    const params = new URL(link).searchParams
    const uri = params.get('redirect_uri')
    challenge = params.get('code_challenge')!
    assert.equal((await original(uri + '?state=no&code=fake')).status, 403)
    await original(uri + '?code=good&state=' + params.get('state'))
  })
  assert.equal(grant.access, 'first')
  const refreshed = await renew(grant)
  assert.equal(refreshed.access, 'second')
  assert.equal(refreshed.refresh, 'rotated')
})
