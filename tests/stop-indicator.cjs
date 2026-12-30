const {app,BrowserWindow}=require('electron')
const {buildSync}=require('esbuild')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const root=mkdtempSync(join(process.env.INBOX_TEST_PARENT || tmpdir(),'b3-stop-test-'))
app.setPath('userData',root)
app.on('window-all-closed',()=>{})
app.whenReady().then(async()=>{
  const bundle=join(root,'fixture.cjs')
  buildSync({entryPoints:['src/attended.ts'],platform:'node',external:['electron'],bundle:true,outfile:bundle})
  const {stopIndicator}=require(bundle)
  for(const sharing of [false,true]){
    let stopped=false
    const handle=await stopIndicator('Test only',()=>{stopped=true},sharing)
    const w=BrowserWindow.getAllWindows()[0]
    if(!w.isVisible()||!w.isAlwaysOnTop())throw Error('Missing stop action')
    w.focus()
    for(const type of ['mouseDown','mouseUp'])w.webContents.sendInputEvent({type,button:'left',clickCount:1,x:80,y:22})
    await new Promise(resolve=>setTimeout(resolve,300))
    if(!stopped)throw Error('Stop failed')
    handle.destroy()
  }
  console.log('Both stop indicators visible and clickable')
  app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
if (!process.env.INBOX_TEST_PARENT) app.on('quit',()=>rmSync(root,{recursive:true,force:true}))
