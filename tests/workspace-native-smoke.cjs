// Two fictional organizations and a personal project through real, encrypted storage and IPC.
const { app, shell, dialog } = require('electron')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { randomBytes } = require('node:crypto')
const dir = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'b3-scope-'))
app.setPath('userData', dir)
if (!process.env.INBOX_TEST_PARENT) app.on('quit', () => rmSync(dir, { recursive: true, force: true }))
for (const k of Object.keys(process.env))
  if (k.startsWith('B3_') || k.startsWith('LIVEAGENT_')) delete process.env[k]
const code = () => randomBytes(32).toString('base64url')
const session = [randomBytes(32).toString('hex'), code(), code()].join('.')
const deviceId = session.split('.')[1],
  expires = Date.now() + 3600000
const loopback = globalThis.fetch
shell.openExternal = async (address) => {
  const url = new URL(address)
  assert.equal(url.origin + url.pathname, 'https://dashboard.b3inbox.com/desktop')
  const params = new URLSearchParams(url.hash.slice(1))
  const response = await loopback(
    'http://127.0.0.1:' +
      params.get('port') +
      '/desktop?state=' +
      params.get('state') +
      '&code=' +
      code(),
  )
  assert.equal(response.status, 200)
}
let confirm = false,
  dialogs = 0
dialog.showMessageBoxSync = (_win, options) => {
  assert.match(options.message, /Move .* to Alpha/)
  assert.equal(options.defaultId, 0)
  dialogs++
  return confirm ? 1 : 0
}
const calls = []
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://dashboard.b3inbox.com/api/desktop')
  const { action, workspace = 'alpha' } = JSON.parse(options.body)
  calls.push(action)
  if (action === 'revoke') return Response.json({ ok: true })
  assert.ok(['exchange', 'list'].includes(action))
  return Response.json({
    session,
    deviceId,
    expires,
    workspace,
    email: 'member@example.test',
    organizations: ['Alpha', 'Beta'].map((name) => ({
      name,
      workspace: name.toLowerCase(),
      role: 'Owner',
    })),
    permissions: { roles: ['Owner'], desktop: true, reports: true, directory: true },
    grants: [],
    devices: [{ id: deviceId, name: 'Test device', expires }],
    invitations: [],
  })
}
const fail = (e) => {
  console.error(e)
  app.exit(1)
}
setTimeout(() => fail('Workspace smoke timed out'), 45000)
app.once('browser-window-created', (_, win) => {
  win.webContents.setBackgroundThrottling(false)
  win.isFocused = () => true
  win.webContents.once('did-finish-load', async () => {
    try {
      const run = (body) =>
        win.webContents.executeJavaScript('(async()=>{const api=window.inbox;' + body + '})()')
      const account = await run(`
 await api.saveProject({name:'Local example',provider:'demo',knowledgeDir:'',codexPath:'codex',accounts:[{mode:'demo',label:'Example',host:'',key:'',department:''}]})
 const s=await api.snapshot()
 return {id:s.projectId,account:s.accountId,device:s.security.device.id}
 `)
      const id = JSON.stringify(account.id)
      await run("await api.organization({type:'signIn'})")
      const state = () =>
        run(
          'const s=await api.snapshot();return {projects:s.projects.map(p=>p.name),workspace:s.workspaceId,personal:s.personalProjects,device:s.security.device.id,account:s.accountId,team:s.team.url}',
        )
      const before = await state()
      assert.equal(before.workspace, 'alpha')
      assert.notEqual(before.device, account.device)
      assert.equal(before.projects.length, 0)
      assert.deepEqual(before.personal, [{ id: account.id, name: 'Local example', accounts: 1 }])
      await assert.rejects(run("await api.switchWorkspace('beta')"))
      await assert.rejects(run("await api.moveProjects('beta',[" + id + '])'))
      const move = "await api.moveProjects('alpha',[" + id + '])'
      await assert.rejects(run(move), /Move cancelled/)
      assert.deepEqual(await state(), before)
      confirm = true
      await run(move)
      const after = await state()
      assert.equal(dialogs, 2)
      assert.equal(after.account, account.account)
      assert.equal(after.team, '')
      assert.equal(after.device, before.device)
      assert.equal(after.personal.length, 0)
      await run('await api.switchWorkspace(null)')
      const personal = await state()
      assert.equal(personal.device, account.device)
      assert.equal(personal.projects.length, 0)
      await assert.rejects(
        run('await api.switchAccount(' + id + ',' + JSON.stringify(account.account) + ')'),
      )
      await run("await api.organization({type:'switch',id:'beta'})")
      const beta = await state()
      assert.equal(beta.workspace, 'beta')
      assert.notEqual(beta.device, after.device)
      assert.equal(beta.projects.length, 0)
      await run("await api.organization({type:'switch',id:'alpha'})")
      assert.deepEqual(await state(), after)
      assert.ok(calls.every((c) => c === 'exchange' || c === 'list'))
      console.log(
        'Passed: personal move confirmation, scoped keys, account isolation, organization switching, no upload',
      )
      app.quit()
    } catch (e) {
      fail(e)
    }
  })
})
require('./start-desktop.cjs')
