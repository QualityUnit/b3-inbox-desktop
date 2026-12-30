import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { speechLanguages, speechWorker, type SpeechEvent } from '../src/speechWorker'

test('dictation requires a native worker, VAD and the selected local model', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'voice-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'models'))
  mkdirSync(join(root, 'bin'))
  const model = join(root, 'models', 'en-es-it-pt.tzf')
  writeFileSync(model, 'fake')
  assert.deepEqual(speechLanguages(root), [])
  writeFileSync(join(root, 'models', 'silero_vad.onnx'), 'fake')
  assert.deepEqual(speechLanguages(root), [])
  writeFileSync(join(root, 'bin', process.platform === 'win32' ? 'b3-speech.exe' : 'b3-speech'), 'fake')
  assert.deepEqual(speechLanguages(root), ['en'])
  if (process.platform !== 'win32') {
    symlinkSync(model, join(root, 'models', 'pl-cs-sk.tzf'))
    assert.deepEqual(speechLanguages(root), ['en'])
  }
  assert.throws(() => speechWorker(root, 'sk', () => {}), /unavailable/)
})
test(
  'decoder commits once on successful exit only, rejects malformed or oversized data and never exposes stderr',
  { skip: process.platform === 'win32', timeout: 8000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'voice-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, 'models'))
    mkdirSync(join(root, 'bin'))
    for (const name of ['en-es-it-pt.tzf', 'silero_vad.onnx'])
      writeFileSync(join(root, 'models', name), 'fake')
    const run = (script: string, chunk = new Uint8Array(640)) =>
      new Promise<SpeechEvent[]>((resolve) => {
        const events: SpeechEvent[] = []
        writeFileSync(
          join(root, 'bin', 'b3-speech'),
          '#!/bin/sh\necho \'sensitive\' >&2\necho \'{"type":"ready"}\'\n/bin/cat >/dev/null\n' +
            script +
            '\n',
          { mode: 0o700 },
        )
        const worker = speechWorker(root, 'en', (e) => {
          events.push(e)
          if (e.type === 'ready') {
            worker.audio(chunk)
            worker.finish()
          } else if (e.type !== 'partial') resolve(events)
        })
      })
    const end = `echo '{"type":"final","text":"Hello!"}'`
    const bad = [{ type: 'ready' }, { type: 'error' }]
    assert.deepEqual(await run(end), [{ type: 'ready' }, { type: 'final', text: 'Hello!' }])
    assert.deepEqual(await run(end + '\nexit 1'), bad)
    assert.deepEqual(await run(end + '\n' + end), bad)
    assert.deepEqual(await run('echo invalid'), bad)
    assert.deepEqual(await run(end, new Uint8Array(4098)), bad)
    assert.deepEqual(await run(end, new Uint8Array(3)), bad)
  },
)
