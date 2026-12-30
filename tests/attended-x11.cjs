// Run only in an isolated Xvfb server, with no host X11 sockets.
const {execFileSync,spawn}=require('node:child_process')
const assert=require('node:assert/strict')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const run=(bin,...args)=>execFileSync(bin,args,{encoding:'utf8'}).trim()
async function main(){
 if(process.env.B3_XVFB_FIXTURE!=='1'||process.env.DISPLAY!==':99')throw Error('Use a dedicated Xvfb fixture')
 const inject=require('../dist/attended.node')
 assert.equal(inject('move',0.2,0.2,''),false)
 const fixture=spawn('xev',['-geometry','600x400+0+0','-name','Fixture'])
 let events=''
 fixture.stdout.on('data',data=>{events+=data.toString()})
 try{
  const w=run('xdotool','search','--sync','--name','Fixture').split('\n')[0]
  const property=(id,value)=>run('xprop','-id',w,'-f',id,'32c','-set',id,String(value))
  run('python3','-c',`
import ctypes as c,sys
x=c.CDLL('libX11.so.6')
x.XOpenDisplay.restype=c.c_void_p
d=c.c_void_p(x.XOpenDisplay(None))
x.XChangeProperty(d,x.XDefaultRootWindow(d),x.XInternAtom(d,b'_NET_ACTIVE_WINDOW',0),33,32,0,c.byref(c.c_ulong(int(sys.argv[1]))),1)
x.XCloseDisplay(d)
`,w)
  run('xdotool','windowfocus',w)
  property('_NET_WM_PID',process.pid)
  assert.equal(inject('move',.2,.2,''),false)
  property('_NET_WM_PID',fixture.pid)
  assert.equal(inject('move',.95,.95,''),false)
  for(const [op,key] of [['move',''],['down',''],['drag',''],['release',''],['scroll','+'],['key','a'],['key','Enter']])
    assert.equal(inject(op,.2,.2,key),true,op)
  assert.equal(inject('key',0,0,'F11'),false)
  await wait(200)
  for(const match of ['ButtonPress','ButtonRelease','KeyPress','KeyRelease','Return','MotionNotify'])assert.ok(events.includes(match),match)
  console.log('X11 motion, click, release, scroll, typing and protected targets passed')
 }finally{fixture.kill()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
