const { app, ipcMain } = require('electron')
const { strict: assert } = require('node:assert')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const root = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'b3-lock-'))
app.setPath('userData', root)
for (const key of Object.keys(process.env)) if (/^(B3_|LIVEAGENT_)/.test(key)) delete process.env[key]
if (!process.env.INBOX_TEST_PARENT) app.on('quit', () => rmSync(root, { recursive: true, force: true }))
setTimeout(() => {
  console.error('Privacy smoke timeout')
  app.exit(1)
}, 30000)

// Observe the real app's startup IPC, including attempted reads before first paint.
let locked = true,
  checks = 0,
  attempt = 0,
  manual = 0,
  resolveLogin,
  pending = false
const forbidden = []
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, listener) =>
  handle(channel, (event, ...args) => {
    if (
      locked &&
      channel.startsWith('inbox:') &&
      !['inbox:organization', 'inbox:privacy', 'inbox:lock'].includes(channel)
    ) {
      forbidden.push(channel)
      return null
    }
    return listener(event, ...args)
  })
app.on('browser-window-created', (_, win) => {
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  const mock = (name, fn) => {
    ipcMain.removeHandler('inbox:' + name)
    ipcMain.handle('inbox:' + name, fn)
  }
  mock('privacy', async () => {
    checks++
    if (checks === 1) return {} // An invalid status must never fall back to personal mode.
    return { locked, managed: true }
  })
  mock('lock', async () => {
    if (pending) {
      pending = false
      resolveLogin?.()
    } else manual++
    locked = true
    // React must discard data before waiting for a native response.
    if (await wc.executeJavaScript("!!document.querySelector('.shell,dialog,aside,.ticketNav')"))
      forbidden.push('stale DOM')
    await new Promise((r) => setTimeout(r, 150))
  })
  const identity = {
    signedIn: true,
    selected: 'fixture',
    email: 'private@example.test',
    organizations: [{ id: 'fixture', name: 'Private Organization', role: 'Owner', grants: [] }],
    invitations: [],
    devices: [],
  }
  mock('organization', async (_, action) => {
    if (!action) return pending ? { ...identity, pendingCode: 'aX49-p' } : identity
    assert.equal(action.type, 'signIn')
    pending = true
    if (++attempt === 1)
      await new Promise((r) => {
        resolveLogin = r
      })
    else if (attempt >= 3) locked = false
    pending = false
    return identity
  })
  const run = (body) =>
    wc.executeJavaScript(`(async()=>{
    const el=s=>document.querySelector(s)
    const wait=async match=>{for(let i=0;i<130;i++){if(match())return;await new Promise(r=>setTimeout(r,40))}throw Error('Timed out '+String(match))}
    const verify=()=>{
      if(el('.shell,dialog,aside,.ticketNav,input,textarea,.orgTrigger') || /private@example|Private Organization|Demo workspace|Sample inbox/i.test(document.body.innerHTML))throw Error('Data escaped privacy screen')
    }
    ${body}
  })()`)
  wc.once('did-finish-load', async () => {
    try {
      await run(`
        await wait(()=>el('.privacyGate [role=alert]'))
        verify()
        el('.privacyGate button').click()
        await wait(()=>el('.privacyGate button img')?.naturalWidth)
        verify()
        el('.privacyGate button').click()
        await wait(()=>el('.privacyGate code')?.textContent==='aX49-p')
        verify()
        el('.privacyGate button').click()
        await wait(()=>el('.privacyGate button img'))
        el('.privacyGate button').click()
        await wait(()=>el('.privacyGate [role=alert]'))
        verify()
      `)
      assert.equal(attempt, 2)
      assert.deepEqual(forbidden, [])
      await run("el('.privacyGate button').click()")
      await run(`
        await wait(()=>el('.ai-wizard .desktopLock'))
        await window.inbox.saveProject({name:'Test workspace',knowledgeDir:'',provider:'demo',codexPath:'codex',accounts:[{label:'Test inbox',mode:'demo',host:'',key:'',department:''}]})
        await wait(()=>el('aside .desktopLock')&&el('.ticketNav')&&el('aside').innerText.includes('Private Organization'))
        el('aside .desktopLock').click()
        await wait(()=>el('.privacyGate button img'))
        verify()
        window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))
        await new Promise(r=>setTimeout(r,2400))
        verify()
        el('.privacyGate button').click()
        await wait(()=>el('aside .desktopLock')&&el('.ticketNav'))
        window.dispatchEvent(new KeyboardEvent('keydown',{key:'L',ctrlKey:true,shiftKey:true}))
        await wait(()=>el('.privacyGate button img'))
        verify()
      `)
      assert.equal(manual, 2)
      assert.deepEqual(forbidden, [])
      console.log(
        'Passed: closed startup gate, no locked data reads, cancelled and denied login, approved unlock, manual lock and DOM cleanup',
      )
      app.exit(0)
    } catch (e) {
      console.error(e)
      app.exit(1)
    }
  })
})
require('./start-desktop.cjs')
