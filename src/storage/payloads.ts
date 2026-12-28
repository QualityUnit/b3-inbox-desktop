import { createHash, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import {
  constants,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

const columns = [
  ['inbox', 'data'],
  ['sources', 'original'],
  ['edits', 'body'],
] as const
const valid = /^(?:[0-9a-f]{48}|[0-9a-f]{48}-[0-9a-f]{64}\.(?:md|json))$/
export const plainAccounts = new WeakSet<DatabaseSync>()
const digest = (body: string) => createHash('sha256').update(body).digest('hex')
export type StorageMode = 'sql' | 'files'

// Immutable payloads are flushed before a pointer can be committed. Only the
// protected accounts have a file encryption key. Standard accounts use a digest.
export class Payloads {
  private key?: Buffer
  private directory: string
  constructor(private db: DatabaseSync) {
    db.exec('create table if not exists fileStorage(id integer primary key, secret text not null)')
    const path = String(db.prepare('pragma database_list').get()?.file || '')
    this.directory = path ? path + '.payloads' : ''
    const row = db.prepare('select secret from fileStorage where id=1').get()
    if (row) {
      this.key = Buffer.from(String(row.secret), 'hex')
      if (row.secret !== '' && this.key.length !== 32) throw Error('Invalid local file key.')
      this.checkFolder()
    }
  }
  get encryptedFiles() {
    return this.key?.length === 32
  }
  get protectedAccount() {
    return !plainAccounts.has(this.db)
  }
  get folder() {
    return this.mode === 'files' ? this.directory : undefined
  }
  get mode(): StorageMode {
    return this.key ? 'files' : 'sql'
  }
  private checkFolder() {
    if (!this.directory || !lstatSync(this.directory).isDirectory())
      throw Error('Account storage folder unavailable.')
  }
  private path(id: string) {
    if (!valid.test(id)) throw Error('Invalid local file reference.')
    this.checkFolder()
    return join(this.directory, id.includes('.') ? id : id + '.b3')
  }
  read(value: string) {
    if (!this.key) return value
    const path = this.path(value)
    if (!lstatSync(path).isFile()) throw Error('Unexpected local file type.')
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1 || (this.encryptedFiles && stat.size < 28))
        throw Error('Invalid account file.')
      const bytes = readFileSync(fd)
      if (!this.encryptedFiles) {
        const body = bytes.toString('utf8')
        if (value.split('-')[1]?.split('.')[0] !== digest(body))
          throw Error('A managed file changed outside b3.inbox. Restore the original before continuing.')
        return body
      }
      const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12))
      decipher.setAAD(Buffer.from(value))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    } finally {
      closeSync(fd)
    }
  }
  private write(text: string, key: Buffer, ticket: boolean) {
    let id = randomBytes(24).toString('hex')
    let bytes: Buffer
    if (key.length) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      cipher.setAAD(Buffer.from(id))
      const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      bytes = Buffer.concat([nonce, cipher.getAuthTag(), encrypted])
    } else {
      id += '-' + digest(text) + (ticket ? '.json' : '.md')
      bytes = Buffer.from(text)
    }
    const fd = openSync(this.path(id), 'wx', 0o600)
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (process.platform !== 'win32') {
      const dir = openSync(this.directory, 'r')
      try {
        fsyncSync(dir)
      } finally {
        closeSync(dir)
      }
    }
    return id
  }
  store(text: string, ticket = false) {
    return this.key ? this.write(text, this.key, ticket) : text
  }
  private remove(id: string) {
    try {
      unlinkSync(this.path(id))
    } catch {
      /* A stale encrypted file cannot invalidate a committed write. */
    }
  }
  discard(old: string) {
    if (this.key) this.remove(old)
  }
  finishUpgrade() {
    // Retry removal after interruption before marking the account protected.
    this.db.exec('create table if not exists retiredPlainFiles(name text primary key)')
    for (const row of this.db.prepare('select name from retiredPlainFiles').all()) {
      const name = String(row.name)
      const path = this.path(name)
      if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path)
      this.db.prepare('delete from retiredPlainFiles where name=?').run(name)
    }
  }
  migrate(mode: StorageMode) {
    const upgrading =
      mode === 'files' && this.mode === 'files' && this.protectedAccount && !this.encryptedFiles
    if (mode === this.mode && !upgrading) return
    if (upgrading) this.finishUpgrade()
    if (!this.directory) throw Error('Connect a local account before moving data.')
    if (mode === 'files' && !lstatSync(this.directory, { throwIfNoEntry: false }))
      mkdirSync(this.directory, { mode: 0o700 })
    this.checkFolder()
    const next =
      mode === 'files' ? (this.protectedAccount ? randomBytes(32) : Buffer.alloc(0)) : undefined
    const retired: string[] = [],
      staged: string[] = []
    this.db.exec('begin immediate')
    try {
      for (const [table, col] of columns) {
        const replace = this.db.prepare('update ' + table + ' set ' + col + '=? where rowid=?')
        const rows = this.db.prepare(
          'select rowid as rid,' +
            col +
            ' as value from ' +
            table +
            ' where ' +
            col +
            ' is not null and rowid>? order by rowid limit 32',
        )
        let cursor = 0
        while (true) {
          const batch = rows.all(cursor)
          if (!batch.length) break
          for (const row of batch) {
            cursor = Number(row.rid)
            const value = String(row.value)
            const replacement = next
              ? this.write(this.read(value), next, table === 'inbox')
              : this.read(value)
            if (next) staged.push(replacement)
            if (this.key) retired.push(value)
            replace.run(replacement, cursor)
          }
        }
      }
      if (upgrading) {
        const remember = this.db.prepare('insert into retiredPlainFiles values(?)')
        for (const name of retired) remember.run(name)
      }
      if (next)
        this.db.prepare('insert or replace into fileStorage values(1,?)').run(next.toString('hex'))
      else this.db.exec('delete from fileStorage where id=1')
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      for (const id of staged) this.remove(id)
      throw error
    }
    this.key?.fill(0)
    this.key = next
    if (upgrading) this.finishUpgrade()
    else for (const id of retired) this.remove(id)
  }
}
