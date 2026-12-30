import { contextBridge, ipcRenderer } from 'electron'
if (process.platform === 'linux') {
  let click: MouseEvent | undefined
  window.addEventListener(
    'click',
    (e) => {
      click =
        e.isTrusted &&
        e.button === 0 &&
        document.hasFocus() &&
        e.target instanceof Element &&
        e.target.closest('button[data-portal-share]')
          ? e
          : undefined
      setTimeout(() => {
        if (click === e) click = undefined
      })
    },
    true,
  )
  const invoke = (...args: unknown[]) => ipcRenderer.invoke('b3:wayland', ...args)
  contextBridge.exposeInMainWorld('desktopPortal', {
    available: () => invoke('available'),
    start: () => {
      if (!click?.eventPhase) throw Error('Choose the assisted sharing button.')
      click = undefined
      return invoke('start')
    },
    read: (id: string, n: number) => invoke('read', id, n),
    close: (id: string) => invoke('close', id),
  })
}
