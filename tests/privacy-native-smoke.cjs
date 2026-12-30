// Exercise the real Electron IPC and renderer replacement with a fictional, local identity.
const { app, shell, powerMonitor } = require('electron')
const { strict: assert } = require('node:assert')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { randomBytes } = require('node:crypto')
const folder = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'b3-lock-'))
app.setPath('userData', folder)
for (const name of Object.keys(process.env))
  if (name.startsWith('B3_') || name.startsWith('LIVEAGENT_')) delete process.env[name]
if (!process.env.INBOX_TEST_PARENT)
  app.on('quit', () => rmSync(folder, { recursive: true, force: true }))
const random = () => randomBytes(32).toString('base64url')
const owner = randomBytes(32).toString('hex')
let subject = owner
const loopback = globalThis.fetch
shell.openExternal = async (address) => {
  const url = new URL(address)
  assert.equal(url.origin + url.pathname, 'https://dashboard.b3inbox.com/desktop')
  const args = new URLSearchParams(url.hash.slice(1))
  const result = await loopback(
    'http://127.0.0.1:' + args.get('port') + '/desktop?state=' + args.get('state') + '&code=' + random(),
  )
  assert.equal(result.status, 200)
}
globalThis.fetch = async (address, init) => {
  assert.equal(address, 'https://dashboard.b3inbox.com/api/desktop')
  const payload = JSON.parse(init.body)
  if (payload.action === 'revoke') return Response.json({ ok: true })
  const deviceId = payload.session?.split('.')[1] || random()
  const expires = Date.now() + 3600000
  return Response.json({
    session: [subject, deviceId, random()].join('.'),
    deviceId,
    expires,
    email: 'owner@example.test',
    organizations: [{ workspace: 'demo', name: 'Private Organization', role: 'Owner' }],
    workspace: 'demo',
    permissions: { roles: ['Owner'], desktop: true, directory: true, reports: true },
    grants: [],
    devices: [{ id: deviceId, name: 'Desktop', expires }],
    invitations: [],
  })
}
const fail = (e) => {
  console.error(e)
  app.exit(1)
}
setTimeout(() => fail('Native lock smoke timed out'), 30000)
let previous,
  round = 0
app.on('browser-window-created', (_, win) => {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.once('did-finish-load', async () => {
    try {
      const run = (body) => wc.executeJavaScript('(async()=>{const api=window.inbox;' + body + '})()')
      const focus = []
      win.isMinimized = () => true
      for (const action of ['restore', 'show', 'focus']) win[action] = () => focus.push(action)
      app.focus = () => focus.push('activate')
      if (!round) {
        assert.deepEqual(await run('return api.privacy()'), { managed: false, locked: false })
      } else {
        assert.ok(previous.isDestroyed())
        assert.deepEqual(await run('return api.privacy()'), { managed: true, locked: true })
        for (const call of [
          'snapshot()',
          'poll("")',
          'phoneStatus()',
          'eraseLocal()',
          'organization({type:"refresh"})',
          'exportDevice()',
        ]) {
          assert.equal(
            await run(
              'try{await api.' +
                call +
                ';return false}catch(e){return e.message.includes("Unlock b3.inbox first")}',
            ),
            true,
          )
        }
        assert.equal(
          await run('return JSON.stringify(await api.organization()).includes("Private Organization")'),
          false,
        )
        subject = randomBytes(32).toString('hex')
        assert.equal(
          await run('try{await api.organization({type:"signIn"});return false}catch(e){return true}'),
          true,
        )
        assert.equal(await run('return (await api.privacy()).locked'), true)
        subject = owner
      }
      assert.deepEqual(focus, [])
      await run('await api.organization({type:"signIn"});await api.snapshot()')
      assert.deepEqual(focus, [
        'restore',
        'show',
        ...(process.platform === 'darwin' ? ['activate'] : []),
        'focus',
      ])
      assert.deepEqual(await run('return api.privacy()'), { managed: true, locked: false })
      assert.equal(await run('return (await api.snapshot()).workspaceId'), 'demo')
      if (round === 0) {
        await run('await api.switchWorkspace(null)')
        assert.equal(await run('return (await api.snapshot()).workspaceId'), '')
      }
      previous = win
      round++
      if (round === 1) await run('void api.lock()').catch(() => {})
      else if (round === 2) powerMonitor.emit('suspend')
      else if (round === 3) await run('void api.organization({type:"signOut"})').catch(() => {})
      else {
        console.log(
          'Passed: native IPC lock, renderer destruction, OS suspend, sign-out, wrong account denial, successful unlock and window focus',
        )
        app.exit(0)
      }
    } catch (e) {
      fail(e)
    }
  })
})
require('./start-desktop.cjs')
