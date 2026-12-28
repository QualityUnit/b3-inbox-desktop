import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { Accounts } from '../src/storage/accounts'
import { cutoff } from '../src/storage/retention'
import { Service, type Dependencies } from '../src/core/service'
import type { Ticket, Item } from '../src/types'

test('calendar month retention clamps at leap day', () => {
  assert.equal(cutoff(Date.parse('2024-05-31T12:34:56Z'), 3), Date.parse('2024-02-29T12:34:56Z'))
})
for (const mode of ['files', 'sql'] as const)
  test(
    'encrypted ' + mode + ' cleanup preserves active work and ignores unchanged reimports',
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'b3-clean-'))
      const master = new DatabaseSync(':memory:')
      const host = 'https://desk.example'
      const remote: Ticket = {
        id: 'old',
        source: 'liveagent',
        subject: 'test',
        customer: 'test',
        updatedAt: '2025-01-01',
        revision: 'a',
        department: 'Test',
        messages: [],
      }
      const deps: Dependencies = {
        encrypt: (s) => Buffer.from(s).toString('base64'),
        decrypt: (s) => Buffer.from(s, 'base64').toString(),
        connect: () => ({
          async testConnection() {},
          async act() {
            throw Error('No external actions')
          },
          async list() {
            return [remote]
          },
        }),
        async generate() {
          throw Error('No AI calls')
        },
      }
      const accounts = new Accounts(master, root, deps)
      const id = randomUUID()
      let db = accounts.open(id)
      t.after(() => {
        db.close()
        master.close()
        rmSync(root, { recursive: true, force: true })
      })
      const first = new Service(db, deps)
      first.configure(
        {
          ...first.settings,
          host,
          key: 'fake',
          mode: 'liveagent',
          provider: 'codex',
          autoDraft: false,
          retentionMonths: 3,
        },
        true,
      )
      assert.equal((await first.snapshot()).localStorageMode, 'sql')
      assert.equal((await first.snapshot()).protectedAccount, true)
      const now = Date.parse('2026-04-01T00:00:00Z')
      const add = (id: string, status: Item['status'], extra: Partial<Item> = {}) => {
        const row = {
          ...remote,
          id,
          status,
          version: 1,
          evidence: [],
          chat: [],
          draft: { body: 'sensitive'.repeat(5000) },
          ...extra,
        }
        db.prepare('insert into inbox values(?,?,?,?)').run(host, id, JSON.stringify(row), 1)
      }
      add('old', 'sent')
      add('closed', 'resolved')
      add('audited', 'sent')
      add('local', 'resolved', { localChangedAt: now - 1000 })
      add('unknown', 'sent', { updatedAt: 'unknown' })
      add('boundary', 'sent', { updatedAt: '2026-01-01' })
      for (const status of ['ready', 'queued', 'uncertain', 'review', 'failed'] as const)
        add(status, status)
      db.prepare('insert into audit values(?,?,?,?,?,?)').run(
        host,
        'audited',
        'a',
        'send',
        'completed',
        '2026-03-30 01:00:00',
      )
      first.moveStorage(mode)
      db.close()
      assert(!readFileSync(join(root, id + '.sqlite')).includes('sensitive'))
      db = accounts.open(id)
      const service = new Service(db, deps)
      const folder = (await service.snapshot()).storageFolder
      const before = Number(db.prepare('pragma page_count').get()?.page_count)
      service.cleanup(now)
      assert.equal(db.prepare('select count(*) as n from inbox').get()?.n, 9)
      if (folder) assert.equal(readdirSync(folder).length, 9)
      else assert(Number(db.prepare('pragma page_count').get()?.page_count) < before)
      assert.equal(db.prepare('select count(*) as n from audit').get()?.n, 1)
      assert.equal(service.phoneItems().length, 9)
      await service.sync()
      assert(!service.phoneItems().some((t) => t.id === 'old'))
      remote.revision = 'b'
      remote.updatedAt = '2026-04-02'
      await service.sync()
      assert.equal(service.phoneItems().find((t) => t.id === 'old')?.status, 'queued')
    },
  )
