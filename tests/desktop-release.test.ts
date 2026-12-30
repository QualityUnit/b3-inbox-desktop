import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
const require = createRequire(import.meta.url)
const { inspect, tag, manifest, filename, authenticate } = require('../scripts/verify-desktop.cjs')
const pkg = require('../package.json')

test('desktop verification binds target, version and bytes and rejects unsigned input', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'b3-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, filename)
  writeFileSync(file, 'abc')
  const data = await manifest(file)
  assert.deepEqual(JSON.parse(data), {
    file: filename,
    version: pkg.version,
    sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  })
  writeFileSync(file, 'def')
  assert.notEqual(await manifest(file), data)
  await assert.rejects(manifest(file + '.other'), /Expected/)
  assert.throws(() => authenticate(data, Buffer.alloc(64), ''), /PUBLIC_KEY/)
  const key = generateKeyPairSync('ed25519')
    .publicKey.export({ format: 'der', type: 'spki' })
    .toString('base64')
  assert.throws(() => authenticate(data, Buffer.alloc(64), key), /signature rejected/)
})

test('desktop staging rejects test scripts, stale versions and missing runtime files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'b3-stage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mac = process.platform === 'darwin'
  const root = join(dir, mac ? 'b3.inbox.app' : tag)
  const app = join(root, mac ? 'Contents/Resources/app' : 'resources/app')
  function write(file: string, data = 'sample') {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  write(
    join(
      root,
      mac ? 'Contents/MacOS/Electron' : process.platform === 'win32' ? 'b3.inbox.exe' : 'b3-inbox',
    ),
  )
  write(join(app, 'package.json'), JSON.stringify(pkg))
  for (const name of [

    'main.cjs',
    'preload.cjs',
    'index.html',
    'assets/bub.png',
    'attended.node',
    ...(process.platform==='linux'?['wayland.py']:[]),
    'knowledge/history.cjs',
  ])
    write(join(app, 'dist', name))
  const manifest = join(app, 'dist/mail-clients.json')
  write(manifest, '{}')
  assert.throws(() => inspect(dir), /ENOENT/)
  write(
    join(
      app,
      'node_modules/better-sqlite3-multiple-ciphers/prebuilds',
      process.platform + '-' + process.arch + '.node',
    ),
  )
  assert.equal(inspect(dir), root)
  write(manifest, '{"client_secret":"never"}')
  assert.throws(() => inspect(dir), /Only public IDs/)
  write(manifest, '{"google":{"client_secret":"never"}}')
  assert.throws(() => inspect(dir), /Invalid Google/)
  write(manifest, '{}')
  write(join(app, 'dist/phone-test.cjs'))
  assert.throws(() => inspect(dir), /Unexpected packaged file/)
  write(join(app, 'package.json'), JSON.stringify({ ...pkg, version: 'stale' }))
  assert.throws(() => inspect(dir), /version/)
})

// RFC 8032 §7.1, test 1. Public verification fixture only, no release key.
test('accepts a known Ed25519 signature only for the authenticated bytes', () => {
  const key = Buffer.from(
    '302a300506032b6570032100' + 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    'hex',
  ).toString('base64')
  const signature = Buffer.from(
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155' +
      '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    'hex',
  )
  authenticate('', signature, key)
  assert.throws(() => authenticate('changed', signature, key), /signature rejected/)
})
