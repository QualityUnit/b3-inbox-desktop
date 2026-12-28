import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openPlain } from '../src/storage/local'
import { plainAccounts } from '../src/storage/payloads'
import { Accounts } from '../src/storage/accounts'
import { parseCommand } from '../src/agents/commands'
import { Service } from '../src/core/service'

const security = {
  encrypt: (s: string) => Buffer.from(s).toString('base64'),
  decrypt: (s: string) => Buffer.from(s, 'base64').toString(),
}
const deps = {
  ...security,
  connect() {
    throw Error()
  },
  async generate(): Promise<never> {
    throw Error()
  },
}
test('legacy plaintext files, automatic encryption on restart, scoped search and SQL restore', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'b3-payloads-'))
  const master = new DatabaseSync(':memory:')
  const accounts = new Accounts(master, root, security)
  const id = randomUUID()
  master.prepare("insert into localAccounts values(?,'plain')").run(id)
  let db = openPlain(join(root, id + '.sqlite'))
  plainAccounts.add(db)
  t.after(() => {
    db.close()
    master.close()
    rmSync(root, { recursive: true, force: true })
  })
  const source = join(root, 'source')
  mkdirSync(source)
  writeFileSync(join(source, 'policy.md'), '# Refunds\nPolicy details')
  let service = new Service(db, deps)
  service.configure({ ...service.settings, knowledgeDir: source, autoDraft: false }, true)
  const guide = service.saveGuide('', '', '# Notebook\nPrivate text')!
  const ticket = JSON.stringify({
    id: 'ticket1',
    status: 'ready',
    source: 'demo',
    messages: [{ text: 'customer message' }],
    draft: { body: 'draft text' },
  })
  db.prepare('insert into inbox values(?,?,?,?)').run('demo', 'ticket1', ticket, 1)
  service.moveStorage('files')
  const folder = (await service.snapshot()).storageFolder!
  assert.equal((await service.snapshot()).protectedAccount, false)
  assert.equal(readdirSync(folder).length, 3)
  const json = join(
    folder,
    readdirSync(folder).find((f) => f.endsWith('.json'))!,
  )
  assert.equal(readFileSync(json, 'utf8'), ticket)
  writeFileSync(json, 'changed')
  assert.throws(() => service.moveStorage('sql'), /changed/)
  assert.equal((await service.snapshot()).localStorageMode, 'files')
  writeFileSync(json, ticket)
  db.close()
  accounts.check(id)
  db = accounts.open(id)
  service = new Service(db, deps)
  assert.equal(service.phoneItems()[0].draft?.body, 'draft text')
  assert.equal(service.guide(guide.id).body, guide.body)
  assert.equal((await service.snapshot()).protectedAccount, true)
  assert.equal((await service.snapshot()).localStorageMode, 'files')
  assert.equal(readdirSync(folder).length, 3)
  for (const name of readdirSync(folder)) {
    assert.match(name, /\.b3$/)
    assert.doesNotMatch(
      readFileSync(join(folder, name), 'utf8'),
      /Private text|customer message|Policy details/,
    )
  }
  assert.equal((await service.searchGuides('money back', 'hybrid'))[0].path, 'policy.md')
  const edit = service.saveGuide(guide.id, guide.version, '# Revised')!
  assert.equal(service.guide(edit.id).body, edit.body)
  service.moveStorage('sql')
  assert.equal(readdirSync(folder).length, 0)
  assert.equal(db.prepare('select data from inbox').get()?.data, ticket)
  assert.equal(service.guide(guide.id).body, edit.body)
})

test('assistant can request guide search but has no storage command', () => {
  assert.deepEqual(parseCommand('knowledge', 'refunds'), { action: 'knowledge', value: 'refunds' })
  assert.throws(() => parseCommand('moveStorage', 'files'))
  assert.throws(() => parseCommand('enableEncryption', '-'))
})
