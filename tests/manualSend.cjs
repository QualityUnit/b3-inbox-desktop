const { app, BrowserWindow, ipcMain } = require('electron')
const { join } = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
const temp = mkdtempSync(join(tmpdir(), 'b3-click-'))
app.setPath('userData', temp)
app.on('quit', () => rmSync(temp, { recursive: true, force: true }))
const timeout = setTimeout(() => app.exit(1), 10000)
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      webPreferences: {
        preload: join(__dirname, '../dist/preload.cjs'),
        sandbox: true,
        contextIsolation: true,
      },
    })
    const wc = win.webContents
    const calls = []
    ipcMain.handle('inbox:sendReviewed', (_, ...args) => {
      calls.push(args)
    })
    await win.loadURL(
      'data:text/html,' +
        encodeURIComponent(
          '<textarea aria-label="Reply draft">Revised</textarea><button data-account="a" data-version="2" data-send-ticket="id">Send</button>',
        ),
    )
    win.show()
    win.focus()
    app.focus({ steal: true })
    const point = await wc.executeJavaScript(`(()=>{
 const b=document.querySelector('button')
 const send=(text)=>window.inbox.sendReviewed('a','id',2,text).catch(()=>{})
 b.onclick=()=>{send('Revised');send('Revised')}
 b.click()
 const r=b.getBoundingClientRect()
 return {x:Math.round(r.x+5),y:Math.round(r.y+5)}
 })()`)
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(calls.length, 0)
    for (const type of ['mouseDown', 'mouseUp'])
      wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 })
    await new Promise((r) => setTimeout(r, 250))
    assert.deepEqual(calls, [['a', 'id', 2, 'Revised']])
    console.log('Passed isolated Send gesture, rejected synthetic click and reuse')
    clearTimeout(timeout)
    app.quit()
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
