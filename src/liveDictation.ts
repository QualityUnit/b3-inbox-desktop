import { ipcRenderer } from 'electron'

export function selectedSpeech() {
  try {
    const choice = localStorage.getItem('b3.voice')
    if (choice === 'en' || choice === 'sk') return choice
  } catch {}
  return 'os'
}

export function startLive(field: HTMLElement, language: 'sk' | 'en', done: () => void) {
  const id = crypto.randomUUID()
  const scope = field.closest('dialog') || document.body
  const prompt = document.createElement('div')
  prompt.className = 'localSpeech'
  prompt.setAttribute('role', 'region')
  prompt.setAttribute('aria-label', 'On-device dictation')
  const label = document.createElement('strong')
  const preview = document.createElement('div')
  preview.setAttribute('role', 'status')
  const controls = document.createElement('div')
  const discard = document.createElement('button')
  discard.type = 'button'
  discard.textContent = 'Cancel'
  const finish = document.createElement('button')
  finish.type = 'button'
  finish.className = 'primary'
  finish.textContent = 'Stop & insert'
  finish.disabled = true
  controls.append(discard, finish)
  prompt.append(label, preview, controls)
  scope.append(prompt)
  const lang = language === 'en' ? 'English' : 'Slovak'
  label.textContent = 'Starting · ' + lang
  preview.textContent = 'Preparing on-device dictation…'
  const input =
    field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field : undefined
  const read = () => (input ? input.value : field.textContent)
  const initial = read()
  const context = field.dataset.voiceContext
  let closed = false,
    stopped = false,
    insert = false,
    final: string | undefined
  function valid() {
    return (
      !closed &&
      field.isConnected &&
      field === document.activeElement &&
      document.hasFocus() &&
      !!field.getClientRects().length &&
      !field.matches(':disabled,[readonly]') &&
      field.dataset.voiceContext === context &&
      read() === initial &&
      prompt.isConnected
    )
  }
  function close() {
    if (closed) return
    closed = true
    clearInterval(guard)
    document.removeEventListener('keydown', key, true)
    window.removeEventListener('blur', close)
    field.removeEventListener('blur', close)
    field.removeEventListener('beforeinput', close)
    ipcRenderer.removeListener('speech:update', update)
    ipcRenderer.send('speech:end', id, false)
    prompt.remove()
    done()
  }
  function error(message: string) {
    close()
    const notice = document.createElement('div')
    notice.className = 'toast voiceHint'
    notice.setAttribute('role', 'alert')
    notice.textContent = message
    scope.append(notice)
    setTimeout(() => notice.remove(), 5500)
  }
  function apply(text: string) {
    if (!valid()) return close()
    if (!text.trim()) return error('No speech detected. Try again.')
    if (
      input &&
      input.maxLength >= 0 &&
      input.value.length - (input.selectionEnd! - input.selectionStart!) + text.length > input.maxLength
    ) {
      return error('Dictation is too long for this field. Try a shorter message.')
    }
    close()
    // Use the focused editor's own native undo + input handling, never a form submit.
    if (!document.execCommand('insertText', false, text))
      error('Could not insert text. Focus the editor and try again.')
  }
  function stop() {
    if (!valid()) return close()
    if (final !== undefined) return apply(final)
    if (finish.disabled || stopped) return
    stopped = true
    insert = true
    finish.disabled = true
    label.textContent = 'Finishing…'
    ipcRenderer.send('speech:end', id, true)
  }
  function key(e: KeyboardEvent) {
    if (!e.isTrusted) return
    if (e.key === 'Escape' || e.key === 'Enter') {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.key === 'Escape') close()
      else if (!e.repeat) stop()
    }
  }
  function update(_: Electron.IpcRendererEvent, session: string, msg: { type: string; text?: string }) {
    if (session !== id) return
    if (!valid()) return close()
    switch (msg.type) {
      case 'listening':
        label.textContent = 'Listening · ' + lang
        preview.textContent = 'Speak now…'
        finish.disabled = false
        break
      case 'partial':
        preview.textContent = msg.text || 'Speak now…'
        preview.scrollTop = preview.scrollHeight
        break
      case 'finishing':
        label.textContent = 'Finishing…'
        stopped = true
        finish.disabled = true
        break
      case 'final':
        final = msg.text ?? ''
        if (insert) return apply(final)
        if (!final.trim()) return error('No speech detected. Try again.')
        label.textContent = 'Recording stopped'
        preview.textContent = final
        finish.textContent = 'Insert'
        finish.disabled = false
        break
      case 'error':
        error('Dictation stopped. Check microphone access or use system dictation in Settings.')
    }
  }
  for (const button of [discard, finish]) {
    button.onmousedown = (e) => e.preventDefault()
    button.onclick = (e) => {
      if (e.isTrusted) (button === discard ? close : stop)()
    }
  }
  const guard = setInterval(() => {
    if (!valid()) close()
  }, 150)
  field.addEventListener('blur', close)
  field.addEventListener('beforeinput', close)
  window.addEventListener('blur', close)
  document.addEventListener('keydown', key, true)
  ipcRenderer.on('speech:update', update)
  ipcRenderer.send('speech:begin', id, language)
  return { field, stop, close }
}
