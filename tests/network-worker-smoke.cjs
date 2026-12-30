// Run after a B3_RUST_REMOTE=1 build. No WebRTC devices or connections are opened.
const { app, BrowserWindow } = require('electron')
const {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  rmSync,
  copyFileSync,
} = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
const root = mkdtempSync(join(tmpdir(), 'b3-network-'))
app.setPath('userData', root)
app.once('quit', () => rmSync(root, { force: true, recursive: true }))
setTimeout(() => app.exit(1), 15000)
app
  .whenReady()
  .then(async () => {
    const dist = process.env.B3_NETWORK_TEST_DIST || join(__dirname, '../dist')
    const file = readdirSync(join(dist, 'assets')).find((f) => /^network\.worker-.*\.js$/.test(f))
    assert.ok(file, 'Rebuild with B3_RUST_REMOTE=1')
    const csp = readFileSync(join(dist, 'index.html'), 'utf8').match(
      /<meta\s+http-equiv="Content-Security-Policy"[^>]+>/,
    )[0]
    writeFileSync(join(root, 'test.html'), '<!doctype html>' + csp)
    copyFileSync(join(dist, 'assets', file), join(root, 'network.js'))
    const win = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    await win.loadFile(join(root, 'test.html'))
    const outcome = await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
 const worker=new Worker('./network.js',{type:'module'})
 const budgets=[]
 const samples=[[5000,50,0],[5000,55,90],[300,50,0],[5000,50,0],[5000,50,0],[5000,50,0]]
 worker.onmessage=({data})=>{
 if(data==='unavailable')return reject(Error('Missing Rust budget'))
 if(data!=='ready')budgets.push(data)
 if(!samples.length){worker.terminate();resolve(budgets);return}
 const [available,rtt,loss]=samples.shift()
 worker.postMessage({cap:2400,available,rtt,loss})
 }
 worker.onerror=e=>reject(new Error(e.message))
 })`)
    assert.deepEqual(outcome, [
      { bitrate: 2400000, fps: 18 },
      { bitrate: 1200000, fps: 12 },
      { bitrate: 159000, fps: 3 },
      { bitrate: 159000, fps: 3 },
      { bitrate: 159000, fps: 3 },
      { bitrate: 198000, fps: 3 },
    ])
    console.log('Passed: packaged screen worker reacted to loss, bandwidth drop and gradual recovery')
    app.exit(0)
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
