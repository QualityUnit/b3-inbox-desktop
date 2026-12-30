import { selectedSpeech, startLive } from './liveDictation'
import { ipcRenderer } from 'electron'
// Isolated preload only. The page cannot initiate speech capture via IPC or synthetic clicks.
export function installDictation() {
  let live: ReturnType<typeof startLive> | undefined
  const start = (field: Element | null) => {
    if (
      !(field instanceof HTMLElement) ||
      !document.hasFocus() ||
      !field.getClientRects().length ||
      field.matches(':disabled,[readonly]') ||
      !field.matches('textarea,input[type=text],input:not([type]),[contenteditable=true]')
    )
      return
    field.focus()
    if (document.activeElement !== field) return
    if (live?.field === field) return live.stop()
    live?.close()
    const mode = selectedSpeech()
    if (mode !== 'os') {
      live = startLive(field, mode, () => {
        live = undefined
      })
      return
    }
    if (process.platform === 'darwin') ipcRenderer.send('inbox:system-dictation')
    else {
      const notice = document.createElement('div')
      notice.className = 'toast voiceHint'
      notice.setAttribute('role', 'status')
      notice.textContent =
        process.platform === 'win32'
          ? 'Press Windows + H to start voice typing.'
          : 'Use your desktop’s dictation shortcut in this field.'
      ;(field.closest('dialog') || document.body).append(notice)
      setTimeout(() => notice.remove(), 4500)
    }
  }
  window.addEventListener(
    'keydown',
    (e) => {
      if (
        !e.isTrusted ||
        e.repeat ||
        e.isComposing ||
        e.altKey ||
        !e.shiftKey ||
        e.code !== 'KeyD' ||
        !(process.platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
      )
        return
      const field = document.activeElement
      if (!field?.matches('[data-voice]')) return
      e.preventDefault()
      start(field)
    },
    true,
  )
  window.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted || e.button !== 0 || !(e.target instanceof Element)) return
      const button = e.target.closest<HTMLButtonElement>('button[data-dictate]')
      if (!button || button.disabled || !button.getClientRects().length) return
      const scope = button.closest('dialog') || document
      const field = [...scope.querySelectorAll<HTMLElement>('[data-voice]')].find(
        (x) => x.dataset.voice === button.dataset.dictate && x.getClientRects().length,
      )
      start(field ?? null)
    },
    true,
  )
}
