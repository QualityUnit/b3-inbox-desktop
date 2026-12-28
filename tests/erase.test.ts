import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  readdirSync,
  rmSync,
  readFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { eraseProfile } from '../src/storage/erase'

test('reset removes managed stores, migration copies and sidecars without following links', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'b3-erase-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'external')
  mkdirSync(source)
  writeFileSync(join(source, 'original.md'), 'keep')
  writeFileSync(join(root, 'other.sqlite'), 'keep')
  for (const stem of ['inbox', randomUUID(), randomUUID()]) {
    const base = join(root, stem + '.sqlite')
    for (const ext of ['', '-wal', '-shm', '-journal']) writeFileSync(base + ext, 'secret')
    for (const ext of ['.vault', '.vault.staging', '.payloads']) {
      mkdirSync(base + ext)
      writeFileSync(join(base + ext, 'key'), 'private')
    }
  }
  symlinkSync(source, join(root, randomUUID() + '.sqlite.payloads'), 'junction')
  eraseProfile(root)
  eraseProfile(root)
  assert.deepEqual(readdirSync(root).sort(), ['external', 'other.sqlite'])
  assert.equal(readFileSync(join(source, 'original.md'), 'utf8'), 'keep')
})
