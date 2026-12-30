import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { root, worker } from './tinyasr-files.mjs'

const tmp = mkdtempSync(join(tmpdir(), 'b3-speech-smoke-'))
const cases = [
  ['en', 'Samantha', 'Please check the status of my order and send me a new invoice.'],
  ['sk', 'Laura', 'Prosím, skontrolujte stav mojej objednávky a pošlite mi novú faktúru.'],
]
const binary = join(tmp, 'speech', 'bin', worker)
const models = join(tmp, 'speech', 'models')

async function stream(lang, pcm, expected) {
  const before = performance.now()
  const child = spawn(binary, [models, lang], { timeout: 30000 })
  const done = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  let ready,
    partial,
    finish,
    final,
    finalText,
    partials = 0
  let audio
  async function play() {
    for (let i = 0; i < pcm.length; i += 640) {
      const chunk = pcm.subarray(i, i + 640)
      await delay(Math.max(0, ready + (i + chunk.length) / 32 - performance.now()))
      if (!child.stdin.write(chunk)) await once(child.stdin, 'drain')
    }
    finish = performance.now()
    child.stdin.end()
  }
  try {
    for await (const line of lines) {
      const data = JSON.parse(line)
      assert.equal(final, undefined)
      if (!ready) {
        assert.equal(data.type, 'ready')
        ready = performance.now()
        audio = play()
      } else if (data.type === 'partial') {
        if (data.text) partial ??= performance.now()
        partials++
      } else {
        assert.equal(data.type, 'final')
        final = performance.now()
        finalText = data.text
      }
    }
    await audio
    assert.deepEqual(await done, [0, null])
    assert.equal(finalText, expected)
    assert.ok(partial < finish, 'Expected a partial while speech was still arriving')
    console.log(
      JSON.stringify({
        lang,
        audioMs: Math.round(pcm.length / 32),
        loadMs: Math.round(ready - before),
        firstTextMs: Math.round(partial - ready),
        finalizationMs: Math.round(final - finish),
        partials,
        exactMatch: true,
      }),
    )
  } finally {
    child.kill()
  }
}
function test(input, dir = models, lang = 'en') {
  const r = spawnSync(binary, [dir, lang], { input, encoding: 'utf8', timeout: 15000 })
  if (r.error) throw r.error
  return r
}
try {
  const pack = (enable) =>
    execFileSync(process.execPath, [join(root, '../../scripts/tinyasr-package.mjs'), tmp], {
      env: { ...process.env, B3_TINYASR: enable },
    })
  pack('0')
  assert.equal(existsSync(binary), false)
  pack('1')
  assert.equal(test(Buffer.alloc(2), models, 'other').status, 1)
  assert.equal(test(Buffer.alloc(1)).status, 1)
  assert.equal(test(Buffer.alloc(2 * 16000 * 121)).status, 1)
  const silence = test(Buffer.alloc(2 * 16000))
  assert.equal(silence.status, 0)
  assert.deepEqual(
    silence.stdout
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s)),
    [{ type: 'ready' }, { type: 'final', text: '' }],
  )
  const bad = join(tmp, 'bad')
  mkdirSync(bad)
  writeFileSync(join(bad, 'en-es-it-pt.tzf'), Buffer.alloc(36923569))
  assert.equal(test(Buffer.alloc(0), bad).status, 1)
  if (process.platform !== 'win32') {
    symlinkSync(models, join(tmp, 'redirect'))
    assert.equal(test(Buffer.alloc(0), join(tmp, 'redirect')).status, 1)
  }
  console.log('Packaging, silence, invalid inputs, model integrity and duration checks passed.')
  for (const [lang, voice, expected] of cases) {
    let file
    if (process.argv[2]) file = join(process.argv[2], lang + '.pcm')
    else {
      if (process.platform !== 'darwin')
        throw Error('Provide a directory with synthetic en.pcm and sk.pcm files.')
      file = join(tmp, lang + '.pcm')
      const aiff = join(tmp, lang + '.aiff')
      execFileSync('/usr/bin/say', ['-v', voice, '-o', aiff, expected])
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-i',
        aiff,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-f',
        's16le',
        file,
      ])
    }
    await stream(lang, readFileSync(file), expected)
  }
} finally {
  rmSync(tmp, { force: true, recursive: true })
}
