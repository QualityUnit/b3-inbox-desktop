import {
  dialog,
  globalShortcut,
  powerMonitor,
  screen,
  systemPreferences,
  Tray,
  nativeImage,
  BrowserWindow,
} from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { controlLease } from './core/controlLease'
import { InputGate, type NativeInput } from './core/assistance'
import { z } from 'zod'

import { wayland } from './wayland'
import { controlHost, waylandHost } from './core/controlHost'
const mac = process.platform === 'darwin'
const shortcut = mac ? 'Command+Shift+Escape' : 'Control+Shift+F11'

// Keep a local stop action visible even on desktops without a system tray.
export async function stopIndicator(label: string, stop: () => void, sharing = false) {
  const { x, y, width } = screen.getPrimaryDisplay().workArea
  const w = Math.min(width, 312)
  const strip = new BrowserWindow({
    x: x + Math.floor((width - w) / 2),
    y: y + (sharing ? 48 : 0),
    width: w,
    height: 44,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    show: false,
    minimizable: false,
    fullscreenable: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      devTools: false,
    },
  })
  const html =
    '<meta charset=utf-8><title>Stop remote support</title><style>body{margin:0}a{display:block;color:white;text-decoration:none;text-align:center;font:bold 14px/44px system-ui;background:' +
    (sharing ? '#106155' : '#ac1c32') +
    '}</style><a href="https://stop.invalid/">' +
    label.replace(/[<>&]/g, '') +
    '</a>'
  strip.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  strip.webContents.on('will-navigate', (e) => {
    e.preventDefault()
    stop()
  })
  strip.on('close', stop)
  strip.on('unresponsive', stop)
  strip.webContents.on('render-process-gone', stop)
  strip.setAlwaysOnTop(true, 'screen-saver')
  try {
    await strip.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    strip.showInactive()
    if (!strip.isVisible()) throw Error('Stop control unavailable')
  } catch (error) {
    if (!strip.isDestroyed()) strip.destroy()
    throw error
  }
  strip.on('hide', stop)
  return {
    destroy() {
      strip.removeListener('close', stop)
      strip.removeListener('hide', stop)
      if (!strip.isDestroyed()) strip.destroy()
    },
  }
}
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
export function attended(
  win: BrowserWindow,
  identity: (peer: string) => string | undefined,
  enabled: () => boolean = () => false,
  selected?: () => void,
) {
  let display = ''
  let generation = 0
  let pending = false
  let grant:
    | {
        id: string
        gate: InputGate
        lease: ReturnType<typeof controlLease>
        peer: string
        identity: string
        tray: { destroy(): void }
        timer: ReturnType<typeof setInterval>
      }
    | undefined
  const portal = wayland(
    win,
    enabled,
    () => {
      display = ''
      revoke()
    },
    selected,
  )
  function revoke() {
    generation++
    const g = grant
    grant = undefined
    if (!g) return
    clearInterval(g.timer)
    g.lease.close()
    try {
      g.gate.close()
    } catch {}
    if (waylandHost()) portal.write('stop', 0, 0, '')
    try {
      globalShortcut.unregister(shortcut)
    } finally {
      g.tray.destroy()
    }
  }
  function invalidate() {
    portal.close()
    display = ''
    revoke()
  }
  const oneScreen = () =>
    waylandHost()
      ? portal.valid() && screen.getAllDisplays().length === 1
      : display !== '' &&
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
        grant.lease.allow(performance.now()) &&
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
        if (m.op === 'pulse') {
          if (waylandHost() && !portal.write('pulse', 0, 0, '')) {
            revoke()
            return
          }
          if (!grant.lease.allow(performance.now(), 'pulse')) return revoke()
        } else if (!win.isFocused()) {
          const now = performance.now()
          const kind = (m.event as { op?: unknown } | null)?.op === 'key' ? 'keyboard' : 'pointer'
          try {
            if (!grant.lease.allow(now, kind) || !grant.gate.apply(m.event, now)) return revoke()
          } catch {
            return revoke()
          }
        }
        return grant.id
      }
      if (pending || !controlHost() || !win.isFocused() || !oneScreen())
        throw Error('Choose assisted sharing on Wayland or share one entire display.')
      revoke()
      const owner = identity(m.peer)
      if (!owner) throw Error('Remote assistance is disabled by team policy.')
      if (mac && !systemPreferences.isTrustedAccessibilityClient(false))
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
            '\n\nOnly allow a trusted person. They may change files, open apps and act as you. Switch to the app you want to share. Return to b3.inbox or press ' +
            (mac ? '⌘⇧Esc' : 'Ctrl+Shift+F11') +
            ' to stop control.',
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
        const inject: NativeInput = waylandHost()
          ? portal.write
          : require(join(__dirname, 'attended.node'))
        if (!globalShortcut.register(shortcut, revoke))
          throw Error('Stop shortcut unavailable. Control disabled.')
        let tray: { destroy(): void } | undefined
        try {
          if (mac) {
            const item = new Tray(nativeImage.createEmpty())
            tray = item
            item.setTitle(m.access === 'keyboard' ? '🔴 Mouse + keys · Stop' : '🔴 Mouse · Stop')
            item.setToolTip('Revoke control for ' + owner)
            item.on('click', revoke)
          } else {
            tray = await stopIndicator(
              m.access === 'keyboard' ? 'Mouse + keyboard · Stop control' : 'Mouse only · Stop control',
              revoke,
            )
          }
          if (generation !== version || !oneScreen() || owner !== identity(m.peer) || !win.isFocused())
            throw Error('Sharing changed before control started.')
          const lease = controlLease(m.access, performance.now())
          if (waylandHost() && !portal.write('grant', 0, 0, m.access))
            throw Error('The system portal did not approve this device.')
          grant = {
            peer: m.peer,
            identity: owner,
            id: randomUUID(),
            gate: new InputGate(m.access, inject),
            lease,
            tray,
            timer: setInterval(valid, 400),
          }
          return grant.id
        } catch (e) {
          if (waylandHost()) portal.write('stop', 0, 0, '')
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
