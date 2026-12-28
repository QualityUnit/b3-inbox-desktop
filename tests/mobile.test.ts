import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startMobileFromEnv } from '../src/mobile/server'

function env(t: TestContext) {
  const old = process.env.B3_MOBILE_CONFIG
  t.after(() => {
    if (old === undefined) delete process.env.B3_MOBILE_CONFIG
    else process.env.B3_MOBILE_CONFIG = old
  })
}
async function fixture(t: TestContext, run?: import('../src/mobile/native').Run) {
  env(t)
  const dir = await mkdtemp(join(tmpdir(), 'b3-mobile-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const cert = join(dir, 'cert.pem'),
    key = join(dir, 'key.pem'),
    path = join(dir, 'mobile.json')
  await writeFile(
    join(dir, 'tls.cnf'),
    '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=Local mobile\n[ext]\nsubjectAltName=IP:127.0.0.1\n',
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-config',
      join(dir, 'tls.cnf'),
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  const ca = await readFile(cert)
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address !== 'string')
  await new Promise<void>((resolve) => listener.close(() => resolve()))
  const origin = 'https://127.0.0.1:' + address.port
  const config = { address: '127.0.0.1', origin, cert, key }
  process.env.B3_MOBILE_CONFIG = path
  await writeFile(path, JSON.stringify(config))
  let account = 'initial'
  const read = () =>
    account
      ? {
          accountId: account,
          items: [
            {
              id: 'secret-id-123456789012',
              subject: '<script>test</script>',
              body: 'Example reply',
              version: 4,
              actions: ['edit'],
              notes: 'internal',
            },
          ],
        }
      : null
  const mobile = await startMobileFromEnv(read, run)
  assert.ok(mobile)
  t.after(() => mobile.close())
  function call(route: string, headers: Record<string, string | undefined> = {}, body?: object) {
    return new Promise<{ status: number; headers: IncomingMessage['headers']; text: string }>(
      (resolve, reject) => {
        const req = request(
          origin + route,
          { ca, method: body ? 'POST' : 'GET', headers, agent: false },
          (res) => {
            let text = ''
            res.setEncoding('utf8')
            res.on('data', (chunk) => {
              text += chunk
            })
            res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text }))
          },
        )
        req.on('error', reject)
        req.end(body ? JSON.stringify(body) : undefined)
      },
    )
  }
  const pair = (link: string, originOverride = origin) =>
    call(
      '/pair',
      { origin: originOverride, 'content-type': 'application/json' },
      { token: new URL(link).hash.slice(1) },
    )
  return { mobile, call, pair, origin, change: (value: string) => (account = value), path, config }
}
test('mobile sharing is disabled without explicit private TLS configuration', async (t) => {
  env(t)
  delete process.env.B3_MOBILE_CONFIG
  assert.equal(await startMobileFromEnv(() => null), undefined)
  process.env.B3_MOBILE_CONFIG = 'mobile.json'
  await assert.rejects(
    startMobileFromEnv(() => null),
    /absolute/,
  )
  const { config, path } = await fixture(t)
  for (const change of [
    { address: '0.0.0.0' },
    { address: '8.8.8.8' },
    { origin: 'https://bad.example' },
    { origin: 'http://127.0.0.1' },
    { origin: 'https://127.0.0.2' },
  ]) {
    await writeFile(path, JSON.stringify({ ...config, ...change }))
    await assert.rejects(startMobileFromEnv(() => null))
  }
})
test('mobile pairing needs a matching desktop code and never exposes metadata or write actions', async (t) => {
  const { mobile, call, pair, origin, change } = await fixture(t)
  const page = await call('/')
  assert.equal(page.status, 200)
  assert.match(page.headers['cache-control']!, /no-store/)
  assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/)
  assert.doesNotMatch(page.text, /Example reply|secret-id|innerHTML/)
  const script = page.text.match(/<script nonce="[^"]+">([\s\S]+?)<\/script>/)
  assert.ok(script)
  assert.doesNotThrow(() => new Function(script[1]))
  const link = mobile.pair()
  assert.ok(link.startsWith(origin + '/#'))
  assert.equal((await pair(link, 'https://evil.example')).status, 403)
  assert.equal((await call('/drafts')).status, 401)
  const [first, second] = await Promise.all([pair(link), pair(link)])
  const result = [first, second].find((r) => r.status === 202)!
  assert.deepEqual([first.status, second.status].sort(), [202, 401])
  const raw = result.headers['set-cookie']![0]
  assert.match(raw, /Path=\/; HttpOnly; Secure; SameSite=Strict/)
  const cookie = raw.split(';')[0]
  const code = JSON.parse(result.text).code
  assert.match(code, /^\d{6}$/)
  assert.deepEqual(mobile.status(), { origin, connected: false, pending: code })
  assert.throws(() => mobile.approve('incorrect'))
  assert.equal((await call('/drafts', { cookie })).text, result.text)
  mobile.approve(code)
  assert.deepEqual(mobile.status(), { origin, connected: true })
  assert.throws(() => mobile.approve(code))
  for (const headers of [
    { host: '127.0.0.1:99' },
    { forwarded: 'for=127.0.0.1' },
    { 'x-forwarded-host': 'localhost' },
    { 'sec-fetch-site': 'cross-site' },
  ]) {
    assert.equal((await call('/drafts', { cookie, ...headers })).status, 403)
  }
  const drafts = await call('/drafts', { cookie })
  assert.equal(drafts.status, 200)
  assert.deepEqual(JSON.parse(drafts.text).items, [
    { subject: '<script>test</script>', body: 'Example reply' },
  ])
  assert.equal((await call('/drafts', { cookie }, { op: 'send' })).status, 404)
  assert.equal((await call('/approve', { cookie }, { code })).status, 404)
  change('other')
  assert.equal((await call('/drafts', { cookie })).status, 401)
  change('initial')
  assert.equal((await call('/drafts', { cookie })).status, 401)
  change('')
  assert.throws(() => mobile.pair())
})
test('links and approval expire after two minutes, only one phone connects and sessions last 15 minutes', async (t) => {
  const { mobile, call, pair } = await fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const expired = mobile.pair()
  now += 120000
  assert.equal((await pair(expired)).status, 401)
  const pending = await pair(mobile.pair())
  now += 120000
  assert.throws(() => mobile.approve(JSON.parse(pending.text).code))
  async function connect() {
    const response = await pair(mobile.pair())
    mobile.approve(JSON.parse(response.text).code)
    return response.headers['set-cookie']![0].split(';')[0]
  }
  const first = await connect(),
    second = await connect()
  assert.equal((await call('/drafts', { cookie: first })).status, 401)
  assert.equal((await call('/drafts', { cookie: second })).status, 200)
  now += 900000
  assert.equal((await call('/drafts', { cookie: second })).status, 401)
  const third = await connect()
  mobile.revoke()
  assert.equal((await call('/drafts', { cookie: third })).status, 401)
  await mobile.close()
  assert.throws(() => mobile.pair())
})
test('native private HTTPS uses a separate one-use bearer, checks Origin and cancels in-flight permissions', async (t) => {
  let writes = 0,
    permitted: (() => boolean) | undefined
  const { mobile, call, origin, pair } = await fixture(t, async (input, valid) => {
    assert.deepEqual(input, { op: 'edit' })
    permitted = valid
    writes++
  })
  const browser = mobile.pair()
  const link = await mobile.native(false)
  assert.equal((await pair(browser)).status, 401)
  const ticket = JSON.parse(Buffer.from(link.split('#')[1], 'base64url').toString())
  assert.equal(ticket.origin, origin)
  assert.equal((await pair(origin + '/#' + ticket.token)).status, 401)
  const headers = { origin, 'content-type': 'application/json', 'x-b3-native': '1' }
  const paired = await call('/pair', headers, { token: ticket.token })
  assert.equal(paired.status, 202)
  assert.equal(paired.headers['set-cookie'], undefined)
  assert.equal((await call('/pair', headers, { token: ticket.token })).status, 401)
  const { token, code } = JSON.parse(paired.text)
  const auth = { ...headers, authorization: 'Bearer ' + token }
  assert.equal((await call('/action', auth, { op: 'edit' })).status, 403)
  assert.equal((await call('/drafts', auth)).status, 202)
  mobile.approve(code)
  assert.equal((await call('/drafts', { cookie: '__Host-b3mobile=' + token })).status, 401)
  const list = await call('/drafts', auth)
  assert.equal(list.status, 200)
  assert.doesNotMatch(list.text, /internal|notes|initial/)
  assert.equal(
    (await call('/action', { ...auth, origin: 'https://other.invalid' }, { op: 'edit' })).status,
    403,
  )
  assert.equal((await call('/action', auth, { op: 'edit' })).status, 200)
  assert.equal(writes, 1)
  assert.equal(permitted!(), true)
  assert.equal((await call('/disconnect', auth, {})).status, 200)
  assert.equal(permitted!(), false)
  assert.equal((await call('/action', auth, { op: 'edit' })).status, 401)
  assert.equal(writes, 1)
})
test('relay-only setup needs explicit WSS URL and never opens a browser listener', async (t) => {
  env(t)
  delete process.env.B3_MOBILE_CONFIG
  const old = process.env.B3_MOBILE_RELAY_CONFIG
  const folder = await mkdtemp(join(tmpdir(), 'b3-test-'))
  t.after(async () => {
    if (old === undefined) delete process.env.B3_MOBILE_RELAY_CONFIG
    else process.env.B3_MOBILE_RELAY_CONFIG = old
    await rm(folder, { recursive: true })
  })
  const path = (process.env.B3_MOBILE_RELAY_CONFIG = join(folder, 'relay.json'))
  const write = (relay: string) => writeFile(path, JSON.stringify({ relay, token: 'a'.repeat(43) }))
  for (const invalid of [
    'ws://relay.test/v1/mobile',
    'wss://relay.b3inbox.com/mobile?token=test',
    'wss://relay.test/mobile',
    'wss://u:p@relay.test/v1/mobile',
    'wss://relay.test/v1/mobile?token=redacted',
  ]) {
    await write(invalid)
    await assert.rejects(startMobileFromEnv(() => null))
  }
  await write('wss://relay.b3inbox.com/mobile')
  const hosted = await startMobileFromEnv(() => null)
  assert.equal(hosted?.relay, 'wss://relay.b3inbox.com/mobile')
  assert.equal(hosted?.status().connected, false)
  await hosted?.close()
  await write('wss://relay.test/v1/mobile')
  const mobile = await startMobileFromEnv(() => null)
  assert.ok(mobile)
  assert.equal(mobile.direct, false)
  assert.throws(() => mobile.pair())
  assert.equal(JSON.stringify(mobile.status()).includes('a'.repeat(43)), false)
  await mobile.close()
})
test('the mobile transport interoperates with the TLS endpoint from pairing through disconnect', async (t) => {
  // Use native request options over a real local HTTPS socket with the fixture CA.
  const load = (file: string) => import('../mobile/' + file + '.ts')
  const { connect } = await load('transport')
  const { parseQR, listing, action } = await load('protocol')
  let write: unknown
  const { mobile, call, origin } = await fixture(t, async (input) => {
    write = input
  })
  let disconnected!: () => void
  const done = new Promise<void>((resolve) => {
    disconnected = resolve
  })
  const phone = connect(parseQR(await mobile.native(false)), {
    webSocket() {
      throw Error('No relay fallback')
    },
    fetch: async (url: string, init: RequestInit) => {
      assert.equal(new URL(url).origin, origin)
      const headers = Object.fromEntries(new Headers(init.headers).entries())
      const path = new URL(url).pathname
      const response = await call(path, headers, init.body ? JSON.parse(String(init.body)) : undefined)
      if (path === '/disconnect') disconnected()
      return {
        url,
        status: response.status,
        redirected: false,
        json: async () => JSON.parse(response.text),
      }
    },
  })
  t.after(() => phone.close())
  const pair = await phone.call('/pair')
  assert.equal(pair.data.code, mobile.status().pending)
  mobile.approve(pair.data.code)
  const { items } = listing.parse((await phone.call('/drafts')).data)
  const body = action('edit', items, 'A new reply')
  assert.equal((await phone.call('/action', body)).status, 200)
  assert.deepEqual(write, body)
  phone.close()
  await done
  assert.equal(mobile.status().connected, false)
})
