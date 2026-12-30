import { desktopCapturer, dialog, Menu, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Never grant persistent access. Only the focused, packaged inbox page may ask,
// and every capture requires a native decision independent of the renderer.
export function installMediaPermissions(
  win: BrowserWindow,
  enabled: () => boolean,
  onSource?: (id: string, label: string) => void,
  displayOnly = false,
  allowCallMedia?: () => boolean,
) {
  const owner = win.webContents
  const session = owner.session
  const page = pathToFileURL(join(__dirname, 'index.html')).href
  const allowed = (check = enabled) => {
    try {
      return (
        !win.isDestroyed() &&
        !owner.isDestroyed() &&
        win.isFocused() &&
        owner.getURL() === page &&
        check()
      )
    } catch {
      return false
    }
  }
  let prompting = false
  session.setPermissionCheckHandler(() => false)
  session.setPermissionRequestHandler((wc, permission, done, details) => {
    if (
      prompting ||
      (displayOnly && !allowCallMedia) ||
      permission !== 'media' ||
      wc !== owner ||
      !details.isMainFrame ||
      details.requestingUrl !== page ||
      !allowed(allowCallMedia) ||
      !('mediaTypes' in details)
    )
      return done(false)
    const kinds = details.mediaTypes
    if (!kinds?.length || !kinds.every((k) => k === 'audio' || k === 'video')) return done(false)
    const names = [kinds.includes('audio') ? 'microphone' : '', kinds.includes('video') ? 'camera' : '']
      .filter(Boolean)
      .join(' and ')
    prompting = true
    void dialog
      .showMessageBox(win, {
        type: 'question',
        message: 'Use your ' + names + ' for this call?',
        detail: 'Other participants can receive live media until you turn it off or leave the call.',
        buttons: ['Cancel', 'Allow this time'],
        cancelId: 0,
        defaultId: 0,
      })
      .then(
        ({ response }) => response === 1 && allowed(allowCallMedia),
        () => false,
      )
      .then((ok) => {
        prompting = false
        done(ok)
      })
  })
  session.setDisplayMediaRequestHandler((request, done) => {
    if (
      prompting ||
      request.frame !== owner.mainFrame ||
      !request.userGesture ||
      !request.videoRequested ||
      request.audioRequested ||
      !allowed()
    )
      return done(null)
    prompting = true
    const choose = async () => {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 0, height: 0 },
      })
      if (!allowed() || !sources.length) return null
      const selected = await new Promise<Electron.DesktopCapturerSource | null>((resolve) => {
        const menu = Menu.buildFromTemplate([
          {
            label: displayOnly ? 'Choose a private preview' : 'Share with call participants',
            enabled: false,
          },
          { type: 'separator' },
          ...sources.map((source) => ({
            label:
              (source.id.startsWith('screen:') ? 'Entire screen · ' : 'Window · ') +
              source.name.replace(/[\u0000-\u001f&\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 120),
            click: () => resolve(source),
          })),
          { type: 'separator' },
          { label: 'Cancel', click: () => resolve(null) },
        ])
        menu.popup({ window: win, callback: () => setImmediate(() => resolve(null)) })
      })
      if (!selected || !allowed() || request.frame !== owner.mainFrame) return null
      onSource?.(
        selected.id.startsWith('screen:') ? selected.display_id : '',
        (selected.id.startsWith('screen:') ? 'Entire screen · ' : 'Window · ') +
          selected.name.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 120),
      )
      return { video: selected }
    }
    void choose()
      .catch(() => null)
      .then((source) => {
        prompting = false
        done(source)
      })
  })
}
