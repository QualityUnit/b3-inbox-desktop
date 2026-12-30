// Run after a B3_RUST_CORE=1 build. Probe the actual compiled worker under the app CSP.
const { app, BrowserWindow } = require('electron')
const { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const assert = require('node:assert/strict')
const root = mkdtempSync(join(tmpdir(), 'b3-worker-'))
app.setPath('userData', root)
app.once('quit', () => rmSync(root, { force: true, recursive: true }))
setTimeout(() => app.exit(1), 15000)
app
  .whenReady()
  .then(async () => {
    const dist = join(__dirname, '../dist')
    const file = readdirSync(join(dist, 'assets')).find((f) => /^topics\.worker-.*\.js$/.test(f))
    const csp = readFileSync(join(dist, 'index.html'), 'utf8').match(
      /<meta\s+http-equiv="Content-Security-Policy"[^>]+>/,
    )[0]
    writeFileSync(join(root, 'test.html'), '<!doctype html>' + csp)
    writeFileSync(
      join(root, 'probe.js'),
      `WebAssembly.Instance=new Proxy(WebAssembly.Instance,{construct(target,args){const obj=Reflect.construct(target,args);if(obj.exports.cluster)postMessage({op:"loaded"});return obj}});\n` +
        readFileSync(join(dist, 'assets', file), 'utf8'),
    )
    const win = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    await win.loadFile(join(root, 'test.html'))
    const outcome = await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
 const worker=new Worker('./probe.js')
 let loaded=false
 worker.onmessage=({data})=>{if(data.op==='loaded')loaded=true;if(data.op==='done')resolve({loaded,groups:data.result.length})}
 worker.onerror=e=>reject(new Error(e.message))
 worker.postMessage({items:Array.from({length:5000},(_,i)=>({id:String(i),subject:i%2?'crimson alpine':'silver landscape',text:'forest',group:''}))})
 })`)
    console.log(outcome)
    assert.ok(outcome.loaded && outcome.groups >= 2)
    app.exit(0)
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
