import { randomBytes, createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import Database from 'better-sqlite3-multiple-ciphers'

interface Security {
  encrypt(v: string): string
  decrypt(v: string): string
}
type Native = InstanceType<typeof Database>
const header = Buffer.from('SQLite format 3\0')
function exists(path: string, dir = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (dir ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
    throw Error('Unexpected database file type.')
  return true
}
function sync(path: string) {
  // Node cannot open directory handles for fsync on Windows. Flush regular files everywhere.
  if (process.platform === 'win32' && lstatSync(path).isDirectory()) return
  // Windows FlushFileBuffers requires a writable handle.
  const fd = openSync(path, process.platform === 'win32' ? 'r+' : 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
function plaintext(path: string) {
  const bytes = Buffer.alloc(header.length)
  const fd = openSync(path, 'r')
  try {
    readSync(fd, bytes)
  } finally {
    closeSync(fd)
  }
  return bytes.equals(header)
}
function signature(path: string) {
  if (!exists(path)) return 'new'
  const fd = openSync(path, 'r')
  const hash = createHash('sha256')
  const bytes = Buffer.alloc(64 * 1024)
  try {
    for (let n; (n = readSync(fd, bytes));) hash.update(bytes.subarray(0, n))
    return hash.digest('hex')
  } finally {
    bytes.fill(0)
    closeSync(fd)
  }
}

function codec(db: Native) {
  // SQLite3 Multiple Ciphers, SQLCipher 4 compatible format. Never put keys in SQL.
  if (
    db.pragma("cipher='sqlcipher'", { simple: true }) !== 'sqlcipher' ||
    db.pragma('legacy=4', { simple: true }) !== '4'
  )
    throw Error('SQLCipher 4 is unavailable.')
}
function integrity(db: Native) {
  if (db.pragma('integrity_check', { simple: true }) !== 'ok')
    throw Error('Local database failed the SQLite integrity check.')
}
function unlock(file: string, key: Buffer) {
  if (!exists(file) || lstatSync(file).size < 512 || plaintext(file))
    throw Error('Expected an encrypted database.')
  const db = new Database(file, { fileMustExist: true })
  try {
    codec(db)
    db.key(key)
    db.exec(
      'pragma temp_store=MEMORY;pragma secure_delete=ON;pragma foreign_keys=ON;pragma synchronous=FULL',
    )
    db.prepare('select count(*) from sqlite_schema').get()
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function noJournals(file: string) {
  for (const suffix of ['-wal', '-shm', '-journal'])
    if (exists(file + suffix))
      throw Error('Database has active journals. Close all other instances before migration.')
}

// Only the private staging copy is rekeyed. Publish the entire key directory
// before replacing the old file, so an interrupted swap can be completed.
function stage(file: string, vault: string, security: Security) {
  const legacy = exists(file)
  if (legacy && !plaintext(file)) throw Error('Missing local database key or unrecognized database.')
  if (!legacy) noJournals(file)
  const temp = vault + '.staging'
  const next = join(temp, 'pending')
  const secret = randomBytes(32).toString('hex')
  const wrapped = security.encrypt(secret)
  if (!wrapped || wrapped.includes(secret) || security.decrypt(wrapped) !== secret)
    throw Error('Local key protection failed.')
  if (exists(temp, true))
    throw Error(
      'Interrupted profile migration. Preserve the staging directory and follow the recovery guide.',
    )
  mkdirSync(temp, { mode: 0o700 })
  const key = Buffer.from(secret)
  try {
    writeFileSync(join(temp, 'key'), wrapped, { mode: 0o600, flag: 'wx', flush: true })
    if (legacy) {
      const source = new Database(file, { fileMustExist: true })
      try {
        source.exec('pragma temp_store=MEMORY;pragma trusted_schema=OFF')
        integrity(source)
        // Switching out of WAL must checkpoint all committed transactions.
        if (source.pragma('journal_mode=DELETE', { simple: true }) !== 'delete')
          throw Error('Unable to checkpoint local database.')
        source.exec('begin exclusive')
        copyFileSync(file, next, constants.COPYFILE_EXCL)
        chmodSync(next, 0o600)
      } finally {
        source.close()
      }
      noJournals(file)
    } else writeFileSync(next, '', { mode: 0o600, flag: 'wx' })
    const original = signature(file)
    if (legacy && original !== signature(next)) throw Error('Local database changed during migration.')
    writeFileSync(join(temp, 'source'), original, { mode: 0o600, flag: 'wx', flush: true })
    const db = new Database(next, { fileMustExist: true })
    try {
      codec(db)
      if (legacy) {
        db.exec('pragma temp_store=MEMORY;pragma trusted_schema=OFF')
        db.rekey(key)
      } else {
        db.key(key)
        db.exec('pragma user_version=0')
      }
    } finally {
      db.close()
    }
    noJournals(next)
    sync(next)
    const check = unlock(next, key)
    try {
      integrity(check)
    } finally {
      check.close()
    }
    if (legacy) {
      const backup = join(temp, 'before.sqlite')
      copyFileSync(next, backup, constants.COPYFILE_EXCL)
      sync(backup)
      if (signature(backup) !== signature(next)) throw Error('Failed to verify migration backup.')
    }
    sync(temp)
    renameSync(temp, vault)
    sync(dirname(file))
  } finally {
    key.fill(0)
    rmSync(temp, { force: true, recursive: true })
  }
}

export function openEncrypted(file: string, security: Security): DatabaseSync {
  const vault = file + '.vault'
  if (!exists(vault, true)) stage(file, vault, security)
  const wrapped = join(vault, 'key')
  if (!exists(wrapped)) throw Error('Missing local database key.')
  const secret = security.decrypt(readFileSync(wrapped, 'utf8'))
  if (!/^[a-f0-9]{64}$/.test(secret)) throw Error('Invalid local database key.')
  const key = Buffer.from(secret)
  try {
    const next = join(vault, 'pending')
    if (exists(next)) {
      noJournals(file)
      noJournals(next)
      if (signature(file) !== readFileSync(join(vault, 'source'), 'utf8'))
        throw Error('Original database changed during migration. Restore manually.')
      const verified = unlock(next, key)
      try {
        integrity(verified)
      } finally {
        verified.close()
      }
      renameSync(next, file)
      sync(dirname(file))
      sync(vault)
    }
    // Existing consumers only use exec, prepare, run/get/all and close.
    return unlock(file, key) as unknown as DatabaseSync
  } finally {
    key.fill(0)
  }
}

export function openPlain(file: string): DatabaseSync {
  if (exists(file + '.vault', true) || exists(file + '.vault.staging', true))
    throw Error('Restore the protected account before opening it.')
  if (exists(file) && !plaintext(file)) throw Error('Expected a standard account database.')
  const db = new Database(file)
  try {
    chmodSync(file, 0o600)
    db.exec(
      'pragma temp_store=MEMORY;pragma secure_delete=ON;pragma foreign_keys=ON;pragma synchronous=FULL',
    )
    return db as unknown as DatabaseSync
  } catch (error) {
    db.close()
    throw error
  }
}
