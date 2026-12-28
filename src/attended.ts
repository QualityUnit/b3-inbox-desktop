import {
  dialog,
  globalShortcut,
  powerMonitor,
  screen,
  systemPreferences,
  Tray,
  nativeImage,
  type BrowserWindow,
} from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { InputGate, type NativeInput } from './core/assistance'
import { z } from 'zod'

const shortcut = 'CommandOrControl+Shift+Escape'
const request = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('grant'),
    peer: z.string().min(1).max(512),
    access: z.enum(['pointer', 'keyboard']),
  }),
  z.strictObject({ op: z.literal('stop') }),
  z.strictObject({ op: z.literal('pulse'), id: z.uuid() }),
  z.strictObject({ op: z.literal('input'), id: z.uuid(), event: z.unknown() }),
])
export function attended(win: BrowserWindow, identity: (peer: string) => string | undefined) {
  let display = ''
  let generation = 0
  let pending = false
  let grant:
    | {
        id: string
        gate: InputGate
        until: number
        last: number
        peer: string
        identity: string
        tray: Tray
        timer: ReturnType<typeof setInterval>
      }
    | undefined
  function revoke() {
    generation++
    const g = grant
    grant = undefined
    if (!g) return
    clearInterval(g.timer)
    globalShortcut.unregister(shortcut)
    g.tray.destroy()
    g.gate.close()
  }
  function invalidate() {
    display = ''
    revoke()
  }
  const oneScreen = () =>
    display !== '' &&
    screen.getAllDisplays().length === 1 &&
    String(screen.getPrimaryDisplay().id) === display
  function valid() {
    if (!grant) return false
    try {
      if (
        !win.isDestroyed() &&
        !win.webContents.isDestroyed() &&
        !win.webContents.isCrashed() &&
        oneScreen() &&
        performance.now() < grant.until &&
        performance.now() - grant.last < 3500 &&
        identity(grant.peer) === grant.identity
      )
        return true
    } catch {}
    revoke()
    return false
  }
  powerMonitor.on('lock-screen', invalidate)
  powerMonitor.on('suspend', invalidate)
  powerMonitor.on('user-did-resign-active', invalidate)
  screen.on('display-metrics-changed', invalidate)
  screen.on('display-added', invalidate)
  screen.on('display-removed', invalidate)
  win.webContents.on('render-process-gone', invalidate)
  win.webContents.on('did-start-navigation', invalidate)
  win.on('unresponsive', invalidate)
  win.on('focus', () => {
    if (grant) revoke()
  })
  win.once('closed', () => {
    invalidate()
    powerMonitor.off('lock-screen', invalidate)
    powerMonitor.off('suspend', invalidate)
    powerMonitor.off('user-did-resign-active', invalidate)
    screen.off('display-metrics-changed', invalidate)
    screen.off('display-added', invalidate)
    screen.off('display-removed', invalidate)
  })
  return {
    source(id: string) {
      invalidate()
      display = id
    },
    async run(raw: unknown) {
      const m = request.parse(raw)
      if (m.op === 'stop') {
        revoke()
        return
      }
      if (m.op !== 'grant') {
        if (!grant || m.id !== grant.id || !valid()) return
        if (m.op === 'pulse') grant.last = performance.now()
        else if (!win.isFocused() && !grant.gate.apply(m.event, performance.now())) {
          revoke()
          return
        }
        return grant.id
      }
      if (pending || process.platform !== 'darwin' || !win.isFocused() || !oneScreen())
        throw Error('Use one Mac display and share the entire screen.')
      revoke()
      const owner = identity(m.peer)
      if (!owner) throw Error('Remote assistance is disabled by team policy.')
      if (!systemPreferences.isTrustedAccessibilityClient(false))
        throw Error('Accessibility access is required on the sharing Mac. View only remains active.')
      const version = generation
      pending = true
      try {
        const decision = await dialog.showMessageBox(win, {
          type: 'warning',
          message:
            'Allow ' +
            (m.access === 'pointer' ? 'mouse control' : 'mouse and keyboard control') +
            ' for five minutes?',
          detail:
            owner +
            '\n\nOnly allow a trusted person. They may change files, open apps and act as you. Switch to the app you want to share. Return to b3.inbox or press ⌘⇧Esc to stop control.',
          buttons: ['Keep view only', 'Allow this time'],
          defaultId: 0,
          cancelId: 0,
        })
        if (
          decision.response !== 1 ||
          generation !== version ||
          !win.isFocused() ||
          !oneScreen() ||
          owner !== identity(m.peer)
        )
          return
        const inject: NativeInput = require(join(__dirname, 'attended.node'))
        if (!globalShortcut.register(shortcut, revoke))
          throw Error('Stop shortcut unavailable. Control disabled.')
        let tray: Tray | undefined
        try {
          tray = new Tray(nativeImage.createEmpty())
          tray.setTitle('🔴 Stop control')
          tray.setToolTip('Click to revoke remote control')
          tray.on('click', revoke)
          const now = performance.now()
          grant = {
            peer: m.peer,
            identity: owner,
            id: randomUUID(),
            gate: new InputGate(m.access, inject),
            last: now,
            until: now + 300000,
            tray,
            timer: setInterval(valid, 400),
          }
          return grant.id
        } catch (e) {
          globalShortcut.unregister(shortcut)
          tray?.destroy()
          throw e
        }
      } finally {
        pending = false
      }
    },
  }
}
