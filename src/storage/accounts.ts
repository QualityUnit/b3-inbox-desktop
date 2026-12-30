import type { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openEncrypted } from './local'
import { Payloads } from './payloads'

// Mode is recorded in the protected profile. Missing vault files must never
// turn a previously encrypted account into an unprotected one.
export class Accounts {
  constructor(
    private master: DatabaseSync,
    private root: string,
    private security: Parameters<typeof openEncrypted>[1],
  ) {
    master.exec('create table if not exists localAccounts(id text primary key, mode text not null)')
  }
  private path(id: string) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('Invalid account database.')
    return join(this.root, id + '.sqlite')
  }
  mode(id: string) {
    return this.master.prepare('select mode from localAccounts where id=?').get(id)?.mode
  }
  check(id: string) {
    const file = this.path(id)
    if (!existsSync(file)) throw Error('Missing account database.')
    if (
      this.mode(id) !== 'encrypted' ||
      !existsSync(file + '.vault') ||
      existsSync(file + '.vault/pending')
    )
      this.open(id).close()
  }
  open(id: string) {
    const file = this.path(id)
    const mode = this.mode(id)
    if (mode !== undefined && !existsSync(file) && !existsSync(file + '.vault/pending'))
      throw Error('Missing account database.')
    if (mode === 'encrypted' && !existsSync(file + '.vault')) throw Error('Missing account vault.')
    const db = openEncrypted(file, this.security)
    if (mode !== 'encrypted') {
      try {
        const files = new Payloads(db)
        if (files.mode === 'files' && !files.encryptedFiles) files.migrate('files')
        files.finishUpgrade()
        this.master.prepare("insert or replace into localAccounts values(?,'encrypted')").run(id)
      } catch (error) {
        db.close()
        throw error
      }
    }
    return db
  }
}
