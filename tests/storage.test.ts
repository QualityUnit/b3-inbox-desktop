import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  statSync,
  copyFileSync,
  renameSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { openEncrypted } from '../src/storage/local'

// Test-only round trip. Production uses Electron safeStorage.
const security = {
  encrypt: (s: string) => Buffer.from(s).toString('base64'),
  decrypt: (v: string) => Buffer.from(v, 'base64').toString('utf8'),
}
function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), 'b3-test-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'inbox.sqlite')
  return { file, vault: file + '.vault' }
}

test('encrypted profile keeps the main database and WAL unreadable to ordinary SQLite', (t) => {
  const { file, vault } = setup(t)
  const db = openEncrypted(file, security)
  db.exec(
    "pragma journal_mode=WAL; create table inbox(id integer primary key,data text); insert into inbox(data) values ('customer@example.test')",
  )
  assert.equal(readFileSync(file + '-wal').includes('customer@example.test'), false)
  db.close()
  assert.equal(readFileSync(file).includes('customer@example.test'), false)
  assert.equal(readFileSync(file).includes('SQLite format 3'), false)
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(vault + '/key').mode & 0o777, 0o600)
  }
  assert.equal(existsSync(vault + '/before.sqlite'), false)
  const plain = new DatabaseSync(file, { readOnly: true })
  try {
    assert.throws(() => plain.prepare('select * from inbox').all())
  } finally {
    plain.close()
  }
  const reopened = openEncrypted(file, security)
  assert.equal(reopened.prepare('select data from inbox').get()?.data, 'customer@example.test')
  reopened.close()
})

test('migration recovers WAL transactions, preserves FTS and creates a readable encrypted rollback copy', (t) => {
  const { file, vault } = setup(t)
  const child = spawnSync(process.execPath, [
    '-e',
    `
 const db=new (require('node:sqlite').DatabaseSync)(process.argv[1])
 db.exec("pragma journal_mode=WAL;pragma wal_autocheckpoint=0;pragma user_version=11;create virtual table guides using fts5(title, body, path, tokenize='porter unicode61'); insert into guides values('Testing','private message','test.md');create table inbox(scope text, id text,data text,primary key(scope,id)); insert into inbox values ('account','23','secret payload')")
 process.exit(0)`,
    file,
  ])
  assert.equal(child.status, 0, child.stderr.toString())
  assert.ok(existsSync(file + '-wal'))
  const db = openEncrypted(file, security)
  assert.equal(db.prepare('pragma user_version').get()?.user_version, 11)
  assert.equal(db.prepare('select id from inbox').get()?.id, '23')
  assert.equal(
    db.prepare('select title from guides where guides match ?').get('private')?.title,
    'Testing',
  )
  db.exec('delete from inbox')
  db.close()
  assert.ok(!readFileSync(vault + '/before.sqlite').includes('secret payload'))
  copyFileSync(vault + '/before.sqlite', file)
  const recovered = openEncrypted(file, security)
  assert.equal(recovered.prepare('select data from inbox').get()?.data, 'secret payload')
  recovered.close()
})

test('unavailable storage, missing keys and wrong keys never cause a plaintext fallback or reset', (t) => {
  const { file, vault } = setup(t)
  assert.throws(
    () =>
      openEncrypted(file, {
        ...security,
        encrypt() {
          throw Error('locked')
        },
      }),
    /locked/,
  )
  assert.equal(existsSync(file), false)
  openEncrypted(file, security).close()
  const before = readFileSync(file)
  assert.throws(() => openEncrypted(file, { ...security, decrypt: () => 'b'.repeat(64) }))
  assert.deepEqual(readFileSync(file), before)
  rmSync(vault, { recursive: true })
  assert.throws(() => openEncrypted(file, security), /Missing/)
  assert.deepEqual(readFileSync(file), before)
  assert.equal(existsSync(vault), false)
})

test('interrupted swap only resumes when the original has not changed', (t) => {
  const { file, vault } = setup(t)
  openEncrypted(file, security).close()
  renameSync(file, vault + '/pending')
  writeFileSync(file, 'unexpected')
  assert.throws(() => openEncrypted(file, security), /changed/)
  assert.equal(readFileSync(file, 'utf8'), 'unexpected')
  rmSync(file)
  openEncrypted(file, security).close()
  assert.equal(existsSync(vault + '/pending'), false)
  rmSync(file)
  assert.throws(() => openEncrypted(file, security), /encrypted database/)
  assert.equal(existsSync(file), false)
})

test('corrupt plaintext input is preserved without publishing a vault', (t) => {
  const { file, vault } = setup(t)
  const damaged = 'SQLite format 3\0' + 'X'.repeat(1024)
  writeFileSync(file, damaged)
  assert.throws(() => openEncrypted(file, security))
  assert.equal(readFileSync(file, 'utf8'), damaged)
  assert.equal(existsSync(vault), false)
})

test('migration leaves an existing staging directory and the original data untouched', (t) => {
  const { file, vault } = setup(t)
  const db = new DatabaseSync(file)
  db.exec('create table inbox(id integer primary key)')
  db.close()
  const original = readFileSync(file)
  mkdirSync(vault + '.staging', { mode: 0o700 })
  writeFileSync(vault + '.staging/pending', 'manual review')
  assert.throws(() => openEncrypted(file, security), /Interrupted/)
  assert.equal(readFileSync(vault + '.staging/pending', 'utf8'), 'manual review')
  assert.deepEqual(readFileSync(file), original)
})
