import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { archiveName, checkRelease, newer } from '../src/core/updates'
test('only signed upgrades for this platform can be staged, with verified bytes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'b3-test-release-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const origin = 'https://release.example'
  const data = Buffer.from('fixture')
  const release = {
    file: archiveName(),
    version: '1.10.0',
    sha256: createHash('sha256').update(data).digest('hex'),
  }
  let content = JSON.stringify(release) + '\n'
  let sig = sign(null, Buffer.from(content), privateKey)
  let payload = Buffer.from('wrong')
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert(url.startsWith(origin + '/' + archiveName()))
    return new Response(url.endsWith('.json') ? content : url.endsWith('.sig') ? sig : payload)
  })
  assert(!newer('1.9.9', '1.10.0'))
  await assert.rejects(checkRelease('http://release.example', key, '1.0.0'))
  assert.equal(await checkRelease(origin, key, '2.0.0'), undefined)
  const update = await checkRelease(origin, key, '1.9.9')
  assert(update)
  await assert.rejects(update.stage(root), /match/)
  assert.deepEqual(await readdir(root), [])
  payload = Buffer.from(data)
  assert.deepEqual(await readFile(await update.stage(root)), data)
  content = JSON.stringify({ ...release, file: 'wrong-target' })
  await assert.rejects(checkRelease(origin, key, '1.0.0'), /signature/)
  sig = sign(null, Buffer.from(content), privateKey)
  await assert.rejects(checkRelease(origin, key, '1.0.0'))
})
