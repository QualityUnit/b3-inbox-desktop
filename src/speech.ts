import { app, BrowserWindow, ipcMain, session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { speechLanguages, speechWorker, type SpeechEvent } from './speechWorker'

// Keep the microphone out of the ticket renderer. Only a separate sandbox, with
// a fixed local document and no network access, can consume this one-shot grant.
export function installSpeech(current: () => BrowserWindow | null) {
  const page = pathToFileURL(join(__dirname, 'index.html')).href
  const captureFile = join(__dirname, 'assets', 'speech.html')
  const capturePage = pathToFileURL(captureFile).href
  const root = app.isPackaged
    ? join(process.resourcesPath, 'speech')
    : join(__dirname, '..', 'native', 'speech', 'runtime')
  const mine = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => {
    const win = current()
    return win &&
      !win.isDestroyed() &&
      e.sender === win.webContents &&
      e.senderFrame === e.sender.mainFrame &&
      e.senderFrame?.url === page
      ? win
      : null
  }
  ipcMain.handle('speech:languages', (e) => (mine(e) ? speechLanguages(root) : []))
  let active: { id: string; stop: (failed?: boolean) => void; finish: () => void } | undefined
  ipcMain.on('speech:begin', (e, id, language) => {
    const owner = mine(e)
    if (!owner?.isFocused() || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return
    const send = (data: SpeechEvent | { type: 'listening' | 'finishing' }) => {
      if (
        !owner.isDestroyed() &&
        !owner.webContents.isDestroyed() &&
        owner.webContents.getURL() === page
      )
        owner.webContents.send('speech:update', id, data)
    }
    active?.stop(true)
    if (language !== 'en' && language !== 'sk') return send({ type: 'error' })
    let capture: BrowserWindow | undefined
    let worker: ReturnType<typeof speechWorker> | undefined
    let finishing = false,
      closed = false
    const deadline = setTimeout(finish, 119000)
    const valid = () =>
      !closed &&
      current() === owner &&
      !owner.isDestroyed() &&
      owner.isFocused() &&
      owner.webContents.getURL() === page
    const fail = () => stop(true)
    function stop(failed = false) {
      if (closed) return
      closed = true
      active = undefined
      clearTimeout(deadline)
      owner!.removeListener('blur', fail)
      owner!.removeListener('closed', fail)
      if (!owner!.isDestroyed()) {
        owner!.webContents.removeListener('did-start-navigation', fail)
        owner!.webContents.removeListener('render-process-gone', fail)
      }
      worker?.stop()
      if (capture && !capture.isDestroyed()) capture.destroy()
      if (failed) send({ type: 'error' })
    }
    function finish() {
      if (finishing || closed) return
      if (!valid()) return fail()
      finishing = true
      if (capture && !capture.isDestroyed()) capture.destroy()
      send({ type: 'finishing' })
      worker?.finish()
    }
    function listen() {
      if (!valid() || finishing) return fail()
      const ses = session.fromPartition('b3-offline-dictation', { cache: false })
      capture = new BrowserWindow({
        show: false,
        focusable: false,
        skipTaskbar: true,
        webPreferences: {
          session: ses,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          devTools: false,
          backgroundThrottling: false,
          preload: join(__dirname, 'assets', 'speech-preload.js'),
        },
      })
      const wc = capture.webContents
      const allowed = () => valid() && !finishing && !wc.isDestroyed() && wc.getURL() === capturePage
      let granted = false
      ses.setPermissionCheckHandler(() => false)
      ses.setDevicePermissionHandler(() => false)
      ses.setPermissionRequestHandler((sender, permission, done, details) => {
        if (
          !granted &&
          allowed() &&
          sender === wc &&
          permission === 'media' &&
          details.isMainFrame &&
          details.requestingUrl === capturePage &&
          'mediaTypes' in details &&
          details.mediaTypes?.length === 1 &&
          details.mediaTypes[0] === 'audio'
        ) {
          granted = true
          return done(true)
        }
        done(false)
      })
      ses.webRequest.onBeforeRequest((d, cb) =>
        cb({ cancel: d.url !== capturePage && !d.url.startsWith('blob:') }),
      )
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      wc.on('will-frame-navigate', (e) => e.preventDefault())
      wc.on('will-navigate', (e) => e.preventDefault())
      wc.once('render-process-gone', fail)
      wc.ipc.on('speech:failed', fail)
      wc.ipc.once('speech:listening', () =>
        allowed() && granted ? send({ type: 'listening' }) : fail(),
      )
      wc.ipc.on('speech:pcm', (ev, pcm) => {
        if (closed || finishing) return
        if (!allowed() || !granted || ev.senderFrame !== wc.mainFrame) return fail()
        worker?.audio(pcm)
      })
      capture.once('closed', () => {
        if (!finishing) fail()
      })
      void capture.loadFile(captureFile).catch(fail)
    }
    active = { id, stop, finish }
    owner.once('blur', fail)
    owner.once('closed', fail)
    owner.webContents.once('did-start-navigation', fail)
    owner.webContents.once('render-process-gone', fail)
    try {
      worker = speechWorker(root, language, (data) => {
        if (!valid() || data.type === 'error') return fail()
        if (data.type === 'ready') {
          try {
            listen()
          } catch {
            fail()
          }
          return
        }
        if (data.type === 'final') stop()
        send(data)
      })
    } catch {
      fail()
    }
  })
  ipcMain.on('speech:end', (e, id, finish) => {
    if (!mine(e) || !active || id !== active.id) return
    if (finish === true) active.finish()
    else active.stop()
  })
  app.on('before-quit', () => active?.stop())
  return () => active?.stop(true)
}
