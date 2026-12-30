import { spawn } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'

export const speechModels = {
  en: 'en-es-it-pt.tzf',
  sk: 'pl-cs-sk.tzf',
} as const
export type Language = keyof typeof speechModels
export type SpeechEvent = { type: 'ready' | 'error' } | { type: 'partial' | 'final'; text: string }

const executable = (root: string) =>
  join(root, 'bin', process.platform === 'win32' ? 'b3-speech.exe' : 'b3-speech')
export function speechLanguages(root: string) {
  function regular(path: string) {
    try {
      return lstatSync(path).isFile()
    } catch {
      return false
    }
  }
  if (!regular(executable(root)) || !regular(join(root, 'models', 'silero_vad.onnx'))) return []
  return (Object.keys(speechModels) as Language[]).filter((l) =>
    regular(join(root, 'models', speechModels[l])),
  )
}

// One local decoder per utterance. Audio never passes through a shell, log or file.
export function speechWorker(root: string, language: Language, notify: (event: SpeechEvent) => void) {
  if (!speechLanguages(root).includes(language)) throw Error('Speech model unavailable.')
  const child = spawn(executable(root), [join(root, 'models'), language], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
  })
  let ready = false,
    ended = false,
    dead = false,
    bytes = 0,
    pending = '',
    final: string | undefined
  let watchdog = setTimeout(fail, 15000)
  function stop() {
    dead = true
    clearTimeout(watchdog)
    if (child.exitCode === null && !child.killed) child.kill('SIGKILL')
  }
  function fail() {
    if (dead) return
    stop()
    notify({ type: 'error' })
  }
  child.once('error', fail)
  child.stdin.once('error', fail)
  child.stdout.once('error', fail)
  child.stdout.setEncoding('utf8').on('data', (s: string) => {
    if (dead) return
    pending += s
    if (pending.length > 131072) return fail()
    let pos
    while (!dead && (pos = pending.indexOf('\n')) !== -1) {
      let e
      try {
        e = JSON.parse(pending.slice(0, pos))
      } catch {
        return fail()
      }
      pending = pending.slice(pos + 1)
      if (!ready && e?.type === 'ready') {
        ready = true
        clearTimeout(watchdog)
        watchdog = setTimeout(fail, 130000)
        notify({ type: 'ready' })
      } else if (ready && final === undefined && typeof e?.text === 'string' && e.text.length <= 24000) {
        if (e.type === 'partial') notify({ type: 'partial', text: e.text })
        else if (e.type === 'final' && ended) final = e.text
        else return fail()
      } else return fail()
    }
  })
  child.once('close', (code) => {
    if (dead) return
    if (code !== 0 || pending || final === undefined) return fail()
    clearTimeout(watchdog)
    dead = true
    notify({ type: 'final', text: final })
  })
  return {
    audio(chunk: Uint8Array) {
      if (dead || ended) return
      if (
        !ready ||
        !(chunk instanceof Uint8Array) ||
        !chunk.length ||
        chunk.length % 2 ||
        chunk.length > 4096 ||
        (bytes += chunk.length) > 120 * 32000 ||
        child.stdin.writableLength > 64000
      )
        return fail()
      child.stdin.write(chunk)
    },
    finish() {
      if (dead || ended) return
      if (!ready) return fail()
      ended = true
      clearTimeout(watchdog)
      watchdog = setTimeout(fail, 10000)
      child.stdin.end()
    },
    stop,
  }
}
