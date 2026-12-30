const { app, BrowserWindow } = require('electron')
const { buildSync } = require('esbuild')
const { mkdtempSync, rmSync } = require('node:fs')
const { join } = require('node:path')
const dir = mkdtempSync(join(process.env.INBOX_TEST_PARENT || require('node:os').tmpdir(), 'b3-control-'))
app.setPath('userData', dir)
if (!process.env.INBOX_TEST_PARENT) app.on('quit', () => rmSync(dir, { recursive: true, force: true }))
const bundle = buildSync({
  stdin: {
    contents: "export * from './src/ui/assistance'; export * from './src/ui/videoCodec'",
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'iife',
  globalName: 'Bridge',
  write: false,
}).outputFiles[0].text
async function loopback() {
  const a = new RTCPeerConnection({ iceServers: [] }),
    b = new RTCPeerConnection({ iceServers: [] })
  const wait = async (match) => {
    for (let n = 0; n < 200; n++) {
      if (match()) return
      await new Promise((r) => setTimeout(r, 25))
    }
    throw Error('Timeout ' + match)
  }
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 360
  const ctx = canvas.getContext('2d')
  const video = canvas.captureStream(10)
  const sender = a.addTransceiver(video.getVideoTracks()[0], { direction: 'sendrecv' }).sender
  const audio = new AudioContext()
  const tone = audio.createOscillator()
  const dest = audio.createMediaStreamDestination()
  tone.connect(dest)
  tone.start()
  await audio.resume()
  a.addTrack(dest.stream.getAudioTracks()[0])
  await Bridge.preferEfficientVideo(a)
  const pair = [a, b].map((pc) =>
    pc.createDataChannel('b3-attended-1', { negotiated: true, id: 10, ordered: true }),
  )
  const events = [],
    reverse = []
  let hosting = true
  const local = new Bridge.Assistance(
    pair[0],
    'peer',
    () => hosting,
    () => {},
    async (req) => {
      events.push(req.op)
      return 'mock'
    },
  )
  const remote = new Bridge.Assistance(
    pair[1],
    'local',
    () => !hosting,
    () => {},
    async (req) => {
      reverse.push(req.op)
      return 'other'
    },
  )
  const negotiate = async (from, to, sdp) => {
    await from.setLocalDescription(sdp)
    await wait(() => from.iceGatheringState === 'complete')
    await to.setRemoteDescription(from.localDescription)
  }
  await negotiate(a, b, await a.createOffer())
  await negotiate(b, a, await b.createAnswer())
  await wait(() => local.ready && remote.ready)
  if (a.sctp.transport.state !== 'connected') throw Error('DTLS unavailable')
  await Bridge.tune(sender, true, true, 1)
  if (sender.getParameters().encodings[0].maxBitrate !== 300000) throw Error('Data saver missing')
  const sink = document.createElement('video')
  sink.srcObject = new MediaStream([b.getReceivers()[0].track])
  sink.muted = true
  document.body.appendChild(sink)
  void sink.play()
  const frames = setInterval(() => {
    ctx.fillStyle = 'hsl(' + Math.floor(performance.now() % 360) + 'deg 50% 50%)'
    ctx.fillRect(0, 0, 640, 360)
    video.getVideoTracks()[0].requestFrame()
  }, 100)
  await wait(() => b.getReceivers()[0].track.muted === false)
  await wait(() => sink.videoWidth > 0)
  const audioRx = b.getReceivers().find((r) => r.track.kind === 'audio')
  await wait(() => audioRx && !audioRx.track.muted)
  const stats = await sender.getStats()
  const outbound = [...stats.values()].find((s) => s.type === 'outbound-rtp' && s.kind === 'video')
  const codec = stats.get(outbound.codecId)?.mimeType
  if (!codec || !outbound.framesEncoded) throw Error('Missing video frames')
  await local.grant('pointer')
  await wait(() => remote.controlling === 'pointer')
  const start = performance.now()
  remote.input({ op: 'move', x: 0.1, y: 0.3 })
  await wait(() => events.includes('input'))
  const elapsed = performance.now() - start
  local.stop()
  await wait(() => !remote.controlling)
  remote.input({ op: 'move', x: 0.2, y: 0.4 })
  if (events.filter((x) => x === 'input').length !== 1) throw Error('Revocation failed')
  hosting = false
  await remote.grant('keyboard')
  await wait(() => local.controlling === 'keyboard')
  local.input({ op: 'key', key: 'a' })
  await wait(() => reverse.includes('input'))
  remote.stop()
  await wait(() => !local.controlling)
  tone.stop()
  dest.stream.getTracks().forEach((t) => t.stop())
  await audio.close()
  clearInterval(frames)
  local.close()
  remote.close()
  video.getTracks().forEach((t) => t.stop())
  a.close()
  b.close()
  return {
    dtls: true,
    codec,
    syntheticAudio: true,
    reverseGrant: true,
    screen: true,
    dataSaver: true,
    revoke: true,
    loopbackCheckMs: Math.round(elapsed),
  }
}
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true },
    })
    require('node:fs').writeFileSync(join(dir, 'fixture.html'), '<body></body>')
    await win.loadFile(join(dir, 'fixture.html'))
    console.log(await win.webContents.executeJavaScript(bundle + '\n(' + loopback.toString() + ')()'))
    app.quit()
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
