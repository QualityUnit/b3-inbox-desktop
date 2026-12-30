const { app, dialog } = require('electron')
const { mkdtempSync, rmSync, readdirSync, existsSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const root = mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(), 'erase-b3-'))
app.setPath('userData', root)
for (const name of Object.keys(process.env))
  if (name.startsWith('B3_') || name.startsWith('LIVEAGENT_')) delete process.env[name]
let calls = 0
const fail = () => app.exit(1)
dialog.showErrorBox = fail
dialog.showMessageBoxSync = (_, opts) => {
  calls++
  if (calls === 3) {
    if (readdirSync(root).some((n) => n.includes('.sqlite'))) return fail()
    console.log('Passed: cancel kept profile, confirmation removed encrypted local stores')
    return 0
  }
  if (opts.defaultId !== 0 || opts.cancelId !== 0) return fail()
  return calls === 1 ? 0 : 1
}
if (!process.env.INBOX_TEST_PARENT) app.on('quit', () => rmSync(root, { recursive: true, force: true }))
setTimeout(fail, 15000)
app.on('browser-window-created', (_, win) =>
  win.webContents.once('did-finish-load', async () => {
    try {
      const click = () => win.webContents.executeJavaScript('window.inbox.eraseLocal()')
      await click()
      assert.equal(calls, 1)
      assert(existsSync(join(root, 'inbox.sqlite')))
      await click()
    } catch {
      if (calls !== 3) fail()
    }
  }),
)
require('./start-desktop.cjs')
