import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { Native } from '../src/mobile/native'
import { hostedRelay, wireLimit } from '../mobile/relay'

// Simulate API Gateway callbacks in memory. No real network, accounts, credentials or writes.
test(
  'hosted phone and desktop exchange encrypted fragments and require new approval after loss',
  { timeout: 5000 },
  async (t) => {
    const load = (name: string) => import('../mobile/' + name + '.ts')
    const [{ connect }, { parseQR, listing, action }] = await Promise.all([
      load('transport'),
      load('protocol'),
    ])
    const token = randomBytes(32).toString('base64url')
    const body = 'private ticket '.repeat(3200)
    const draft = { id: 'a'.repeat(22), version: 1, subject: 'Question', body, actions: ['edit'] }
    let applied: unknown
    let allowed: (() => boolean) | undefined
    let starts = 0
    let room = ''
    let joined = false
    let receivedBytes = 0
    const frames: string[] = []
    const desktopSocket = Object.assign(new EventEmitter(), {
      readyState: WebSocket.OPEN,
      terminate() {
        setImmediate(() => phoneSocket.onclose())
      },
      send(data: string) {
        if (!room) {
          const hello = JSON.parse(data)
          assert.equal(hello.role, 'desktop')
          assert.equal(hello.token, token)
          room = hello.room
          setImmediate(() => toDesktop('waiting'))
          return
        }
        receivedBytes += data.length
        forward(data, toPhone)
      },
    })
    const phoneSocket = {
      onopen() {},
      onclose() {},
      onmessage(_e: { data: ArrayBuffer }) {},
      close() {
        setImmediate(() => desktopSocket.emit('close'))
      },
      send(data: string) {
        if (!joined) {
          assert.deepEqual(JSON.parse(data), { role: 'phone', room })
          joined = true
          setImmediate(() => {
            toDesktop('ready')
            toPhone('ready')
          })
          return
        }
        forward(data, toDesktop)
      },
    }
    function toDesktop(data: string) {
      desktopSocket.emit('message', Buffer.from(data), true)
    }
    function toPhone(data: string) {
      phoneSocket.onmessage({ data: new TextEncoder().encode(data).buffer })
    }
    function forward(data: string, receive: (s: string) => void) {
      assert.ok(Buffer.byteLength(data) <= wireLimit)
      assert.ok(!data.includes('private ticket') && !data.includes('changed') && !data.includes(token))
      frames.push(data)
      if (frames.length === JSON.parse(data).total) {
        const parts = frames.splice(0).reverse()
        setImmediate(() => parts.forEach(receive))
      }
    }
    const desktop = new Native(
      () => ({ accountId: 'test', items: [draft] }),
      async (input, valid) => {
        assert(valid())
        applied = input
        allowed = valid
      },
      { relay: hostedRelay, token },
      (url, opts) => {
        assert.equal(url, hostedRelay)
        assert.equal(opts.followRedirects, false)
        if (!starts++) {
          const interrupted = Object.assign(new EventEmitter(), {
            terminate() {
              interrupted.emit('close')
            },
          })
          setImmediate(() => interrupted.emit('error', Object.assign(Error(), { code: 'ECONNRESET' })))
          return interrupted as unknown as WebSocket
        }
        setImmediate(() => desktopSocket.emit('open'))
        return desktopSocket as unknown as WebSocket
      },
      {
        begin: async () => 'x'.repeat(43),
        finish: async (request, receipt) => {
          assert.equal(request, 'x'.repeat(43))
          assert.equal(receipt, 'y'.repeat(43))
        },
      },
    )
    t.after(() => desktop.revoke())
    assert.equal(starts, 0)
    const first = parseQR(await desktop.pair())
    const now = Date.now()
    t.mock.method(Date, 'now', () => now + 10001)
    const qr = parseQR(desktop.currentCode()!.link)
    assert.equal(first.room, qr.room)
    assert.notEqual(first.key, qr.key)
    assert.equal(starts, 2)
    assert.equal(qr.relay, hostedRelay)
    assert.equal(qr.room, room)
    assert(!JSON.stringify(qr).includes(token))
    let disconnected!: () => void
    const lost = new Promise<void>((resolve) => {
      disconnected = resolve
    })
    const phone = connect(qr, {
      webSocket: (url: string) => {
        assert.equal(url, hostedRelay)
        setImmediate(() => phoneSocket.onopen())
        return phoneSocket
      },
      fetch: () => assert.fail('unexpected HTTP fallback'),
      disconnected,
    })
    t.after(() => phone.close())
    const {
      data: { code, passkey },
    } = await phone.call('/pair')
    assert.equal(passkey, 'x'.repeat(43))
    assert.throws(() => desktop.approve(code))
    assert.equal((await phone.call('/passkey', { receipt: 'y'.repeat(43) })).status, 200)
    assert.equal(desktop.status()?.pending, code)
    assert.equal((await phone.call('/drafts')).status, 202)
    desktop.approve(code)
    const { items } = listing.parse((await phone.call('/drafts')).data)
    assert.deepEqual(items, [draft])
    assert.ok(receivedBytes > 50000)
    receivedBytes = 0
    items[0].body = 'local UI mutation'
    const unchanged = await phone.call('/drafts')
    assert.deepEqual(unchanged.data.items, [draft])
    assert.ok(receivedBytes > 0 && receivedBytes < 512)
    draft.actions = []
    const changed = await phone.call('/drafts')
    assert.deepEqual(changed.data.items, [draft])
    assert.ok(receivedBytes > 50000)
    draft.actions = ['edit']
    const edit = action('edit', (await phone.call('/drafts')).data.items, 'changed '.repeat(5000))
    assert.equal((await phone.call('/action', edit)).status, 200)
    assert.deepEqual(applied, edit)
    desktop.revoke()
    await lost
    assert.equal(allowed?.(), false)
    await assert.rejects(phone.call('/drafts'))
    assert.equal(starts, 2)
  },
)

test('native QR expires at ten seconds even without a repaint, stops on claim and cannot extend pairing', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const desktop = new Native(
    () => ({ accountId: 'demo', items: [] }),
    async () => {},
  )
  t.after(() => desktop.revoke())
  const token = (link: string) =>
    JSON.parse(Buffer.from(link.split('#')[1], 'base64url').toString()).token
  const origin = 'https://127.0.0.1:1234'
  const first = await desktop.pair(origin)
  now += 9999
  assert.equal(desktop.currentCode()?.link, first)
  now++
  assert.equal((await desktop.request('/pair', { token: token(first) })).status, 401)
  const next = desktop.currentCode()!
  assert.notEqual(next.link, first)
  assert.equal((await desktop.request('/pair', { token: token(first) })).status, 401)
  assert.equal((await desktop.request('/pair', { token: token(next.link) })).status, 202)
  const pending = desktop.status()!.pending!
  now += 20000
  assert.equal(desktop.currentCode(), undefined)
  desktop.approve(pending)
  assert.equal(desktop.status()?.connected, true)
  assert.equal(desktop.currentCode(), undefined)
  await desktop.pair(origin)
  now += 119000
  assert.equal(desktop.currentCode()?.expires, now + 1000)
  now += 1000
  assert.equal(desktop.currentCode(), undefined)
  assert.equal(desktop.status(), undefined)
})

test('phone proof is required before desktop approval and never replaces it', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const desktop = new Native(
    () => ({ accountId: 'a', items: [] }),
    async () => {},
    undefined,
    undefined,
    {
      begin: async () => 'a'.repeat(43),
      finish: async (request, receipt) => {
        assert.equal(request, 'a'.repeat(43))
        assert.equal(receipt, 'b'.repeat(43))
      },
    },
  )
  t.after(() => desktop.revoke())
  async function claim() {
    const link = await desktop.pair('https://127.0.0.1:1234')
    const { token } = JSON.parse(Buffer.from(link.split('#')[1], 'base64url').toString())
    const { data } = await desktop.request('/pair', { token })
    assert.equal((await desktop.request('/pair', { token })).status, 401)
    const result = data as { token: string; code: string; passkey: string }
    assert.equal(result.passkey, 'a'.repeat(43))
    assert.equal(desktop.status()?.pending, undefined)
    assert.throws(() => desktop.approve(result.code))
    assert.equal((await desktop.request('/drafts', {}, result.token)).status, 403)
    return result
  }
  const bad = await claim()
  assert.equal((await desktop.request('/passkey', { receipt: 'x'.repeat(43) }, bad.token)).status, 403)
  assert.equal(desktop.status(), undefined)
  const cancelled = await claim()
  assert.equal((await desktop.request('/disconnect', {}, cancelled.token)).status, 200)
  assert.equal(desktop.status(), undefined)
  assert.throws(() => desktop.approve(cancelled.code))
  const expired = await claim()
  now += 120001
  const verify = (token: string) => desktop.request('/passkey', { receipt: 'b'.repeat(43) }, token)
  assert.equal((await verify(expired.token)).status, 401)
  const { token, code } = await claim()
  assert.equal((await verify(token)).status, 200)
  assert.equal((await verify(token)).status, 403)
  assert.equal((await desktop.request('/drafts', {}, token)).status, 202)
  desktop.approve(code)
  assert.equal((await desktop.request('/drafts', {}, token)).status, 200)
})
