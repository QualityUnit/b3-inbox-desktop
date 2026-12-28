import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Projects } from '../src/core/projects'
import type { Dependencies } from '../src/core/service'
import { demoTickets } from '../src/knowledge/demo'
import type { NewProject } from '../src/types'

const tick = () => new Promise<void>((done) => setImmediate(done))

function fixture(targets: number[], before: () => Promise<void> = async () => {}) {
  const calls: string[] = []
  let syncError = ''
  const db = new DatabaseSync(':memory:')
  const accounts = new Map<string, DatabaseSync>()
  const deps: Dependencies = {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: (host) => ({
      async testConnection() {},
      async list() {
        if (syncError) throw Error(syncError)
        return demoTickets()
          .slice(0, 8)
          .map((t) => ({ ...t, customer: host, source: 'liveagent' as const }))
      },
      async act() {
        throw Error('Must never send')
      },
    }),
    async generate(_, t, __, ___, ____, meter) {
      calls.push(t.id)
      await before()
      meter?.(50)
      return { body: 'Needs review', reason: 'No evidence', group: 'General', needsInput: true }
    },
  }
  const home = mkdtempSync(join(tmpdir(), 'b3-test-home-'))
  after(() => rmSync(home, { recursive: true, force: true }))
  const open = () =>
    new Projects(
      db,
      deps,
      (id) => {
        if (!accounts.has(id)) accounts.set(id, new DatabaseSync(':memory:'))
        return accounts.get(id)!
      },
      home,
    )
  const input: NewProject = {
    name: 'Private test',
    knowledgeDir: '',
    provider: 'codex',
    codexPath: 'codex',
    accounts: targets.map((target, i) => ({
      label: 'Account ' + i,
      host: 'https://desk-' + i + '.example',
      mode: 'liveagent',
      key: 'test',
      department: '',
      target,
    })),
  }
  return {
    p: open(),
    input,
    open,
    calls,
    setError: (v: string) => {
      syncError = v
    },
  }
}

test('on-demand account never starts AI on startup, sync, scheduled fill or restart', async () => {
  const { p, input, open, calls } = fixture([0])
  await p.saveProject(input)
  await tick()
  const s = p.service
  await s.sync()
  s.tasks.set('draft', 5, 0)
  await s.tasks.tick((job) => s.runJob(job), 300000)
  assert.equal(calls.length, 0)
  const item = (await p.snapshot()).items[3]
  await s.prepareOne(item.id, item.version)
  await assert.rejects(s.prepareOne(item.id, item.version), /changed/)
  assert.deepEqual(calls, [item.id])
  const reopened = open()
  await reopened.service.start()
  const state = await reopened.snapshot()
  assert.equal(state.settings.target, 0)
  assert.equal(state.activity.tokens, 50)
  assert.equal(state.items.filter((t) => t.status === 'review').length, 1)
  assert.equal(calls.length, 1)
})

test('in-progress and review drafts reserve slots, reductions retain work and increases refill only the difference', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { p, input, open, calls } = fixture([5], () => gate)
  await p.saveProject(input)
  await tick()
  assert.equal(calls.length, 2)
  await p.service.sync()
  assert.equal(calls.length, 2)
  await p.configure({ ...p.service.settings, target: 0 })
  release()
  await tick()
  assert.equal(calls.length, 2)
  assert.equal((await p.snapshot()).items.filter((t) => t.status === 'review').length, 2)
  assert.equal(open().service.settings.target, 0)
  await p.configure({ ...p.service.settings, target: 1 })
  await p.service.runJob('draft')
  assert.equal(calls.length, 2)
  await p.configure({ ...p.service.settings, target: 5 })
  await tick()
  assert.equal(calls.length, 5)
  assert.equal(new Set(calls).size, 5)
  await p.service.sync()
  await p.service.runJob('draft')
  assert.equal(calls.length, 5)
})

test('switching accounts while AI is busy stops replenishment on the inactive account', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const { p, input, calls } = fixture([6, 0], () => gate)
  await p.saveProject(input)
  await tick()
  const first = await p.snapshot()
  const inactive = p.service
  await p.switchAccount(first.projectId, first.projects[0].accounts[1].id)
  release()
  await tick()
  assert.equal(calls.length, 2)
  assert.equal(p.service.settings.target, 0)
  await inactive.runJob('draft')
  assert.equal(calls.length, 2)
  await p.switchAccount(first.projectId, first.accountId)
  await tick()
  assert.equal(calls.length, 6)
})

test('provider failures cannot spend the rest of the queue, explicit retry is scoped', async () => {
  const { p, input, calls } = fixture([1], async () => {
    throw Error('Quota exhausted')
  })
  await p.saveProject(input)
  await tick()
  await p.service.sync()
  await p.service.runJob('draft')
  assert.equal(calls.length, 1)
  await p.service.retry(calls[0])
  await tick()
  assert.deepEqual(calls, [calls[0], calls[0]])
})

test('invalid queue sizes fail before an account or provider call is started', async () => {
  for (const n of [-1, 0.5, 101, NaN]) {
    const { p, input, calls } = fixture([n])
    await assert.rejects(p.saveProject(input))
    assert.equal(p.connected, false)
    assert.equal(calls.length, 0)
  }
})

test('failed sync and OAuth quota pauses block automatic work on cached rows, including after restart', async () => {
  const { p, input, open, calls, setError } = fixture([0])
  const account = input.accounts[0]
  account.key = p.grantLive({
    host: account.host,
    expires: Date.now() + 3600000,
    access: 'test',
  } as Parameters<Projects['grantLive']>[0])
  await p.saveProject(input)
  await tick()
  assert.equal((await p.snapshot()).items.length, 8)
  setError('Unavailable')
  await assert.rejects(p.service.sync(), /Unavailable/)
  await p.configure({ ...p.service.settings, target: 2 })
  assert.match(await p.service.runJob('draft'), /successful inbox sync/)
  assert.equal(calls.length, 0)
  setError('')
  await p.service.sync()
  await tick()
  assert.equal(calls.length, 2)
  setError('MCP error -32050')
  await p.service.sync()
  await p.configure({ ...p.service.settings, target: 5 })
  setError('')
  const reopened = open()
  await reopened.service.start()
  assert.match((await reopened.snapshot()).notice, /daily limit/)
  await reopened.service.runJob('draft')
  assert.equal(calls.length, 2)
})

test('limits count only outstanding drafts and never exceed locally available queued tickets', async () => {
  const { p, input, calls } = fixture([100])
  await p.saveProject(input)
  await tick()
  assert.equal(calls.length, 8)
  const { draftAhead } = await import('../src/core/draftAhead')
  const rows = [
    { status: 'ready' },
    { status: 'review' },
    { status: 'preparing' },
    { status: 'failed' },
    { status: 'sent' },
    { status: 'resolved' },
    { status: 'queued' },
    { status: 'queued' },
  ] as const
  assert.deepEqual(draftAhead({ target: 5 }, rows), {
    target: 5,
    prepared: 2,
    inFlight: 1,
    failed: 1,
    slots: 1,
  })
  assert.equal(draftAhead({ target: 100 }, rows).slots, 2)
  assert.equal(draftAhead({ target: 5, autoDraft: false }, rows).slots, 0)
})

test('sync window expands only for larger selected queues', async () => {
  const { candidateLimit } = await import('../src/core/draftAhead')
  assert.equal(candidateLimit({ target: 0 }), 25)
  assert.equal(candidateLimit({ target: 10 }), 25)
  assert.equal(candidateLimit({ target: 100 }), 100)
  assert.equal(candidateLimit({ target: 80, autoDraft: false }), 25)
})

test('daily automatic cap persists across restart, permits manual requests and blocks scheduled refill', async () => {
  const { p, input, calls, open } = fixture([8])
  input.accounts[0].dailyDraftLimit = 1
  await p.saveProject(input)
  await tick()
  assert.equal(calls.length, 1)
  const next = open()
  await next.service.start()
  await tick()
  assert.equal((await next.snapshot()).autoDraftsToday, 1)
  assert.match(await next.service.runJob('draft'), /Daily/)
  const queued = (await next.snapshot()).items.find((t) => t.status === 'queued')!
  await next.service.prepareOne(queued.id, queued.version)
  assert.equal(calls.length, 2)
  assert.equal((await next.snapshot()).autoDraftsToday, 1)
  await next.configure({ ...next.service.settings, dailyDraftLimit: 3 })
  await tick()
  assert.equal(calls.length, 4)
  assert.equal((await next.snapshot()).autoDraftsToday, 3)
})
test('new UTC day has an independent daily allowance and invalid limits fail closed', async () => {
  const { DailyDrafts } = await import('../src/core/dailyDrafts')
  const db = new DatabaseSync(':memory:')
  const counter = new DailyDrafts(db)
  const d = new Date('2026-01-01T23:59:59Z')
  assert.equal(counter.reserve(1, d), true)
  assert.equal(counter.reserve(1, d), false)
  assert.equal(counter.reserve(1, new Date('2026-01-02T00:00:00Z')), true)
  assert.throws(() => counter.reserve(-1))
  db.close()
})

test('switching a checked account agent keeps the draft, history, target and write setting', async () => {
  const { p, input, open, calls } = fixture([1])
  input.claudePath = process.platform === 'win32' ? 'C:\\agents\\claude.exe' : '/opt/agents/claude'
  await p.saveProject(input)
  await tick()
  const before = await p.snapshot()
  assert.ok(before.items.some((t) => t.draft))
  assert.ok(p.providerChoices(before.accountId).includes('claude'))
  await assert.rejects(
    p.switchProvider('different', 'claude', async () => assert.fail()),
    /Account changed/,
  )
  await assert.rejects(
    p.switchProvider(before.accountId, 'claude', async () => {
      throw Error('Sign in first')
    }),
    /Sign in/,
  )
  assert.equal(p.service.settings.provider, 'codex')
  await p.switchProvider(before.accountId, 'claude', async (id, path) => {
    assert.equal(id, 'claude')
    assert.equal(path, input.claudePath)
  })
  const after = await p.snapshot()
  assert.deepEqual(after.settings, { ...before.settings, provider: 'claude' })
  assert.deepEqual(after.items, before.items)
  assert.equal(calls.length, 1)
  const saved = await open().snapshot()
  assert.equal(saved.settings.provider, 'claude')
  assert.deepEqual(
    saved.items.map((t) => t.draft),
    before.items.map((t) => t.draft),
  )
})
