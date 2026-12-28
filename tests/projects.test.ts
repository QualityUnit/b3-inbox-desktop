import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Projects } from '../src/core/projects'
import type { Dependencies } from '../src/core/service'
import type { NewProject, NewAccount, Ticket } from '../src/types'
import { demoTickets } from '../src/knowledge/demo'
const demo: NewProject = {
  name: 'Sample',
  provider: 'demo',
  knowledgeDir: '',
  codexPath: 'codex',
  accounts: [{ mode: 'demo', label: 'Sample', host: '', key: '', department: '' }],
}
function fixture(generateClaude?: Dependencies['generate']) {
  const db = new DatabaseSync(':memory:')
  const stores = new Map<string, DatabaseSync>()
  const calls: string[] = []
  const deps: Dependencies = {
    generateClaude,
    encrypt: (v) => 'secure' + v,
    decrypt: (v) => v.slice(6),
    connect(host, key, mode) {
      return {
        async testConnection() {},
        async list() {
          return demoTickets()
            .slice(0, 3)
            .map((t): Ticket => ({
              ...t,
              subject: 'Retention onboarding',
              source: mode,
              customer: host,
              revision: key + '-revision',
            }))
        },
        async act(t) {
          calls.push(t.id)
          if (calls.length === 2) throw Error('Network failed')
        },
      }
    },
    async generate(t, ticket, refs, chat, previous, onTokens, searches) {
      if (!searches?.length)
        return { group: 'kb.syntax', body: 'Retention', reason: 'Find policy', needsInput: false }
      return {
        body: refs.map((e) => e.text).join(' '),
        reason: 'based on policy',
        group: 'test',
        needsInput: false,
      }
    },
  }
  const home = mkdtempSync(join(tmpdir(), 'b3-test-home-'))
  after(() => rmSync(home, { recursive: true, force: true }))
  const open = () =>
    new Projects(
      db,
      deps,
      (id) => {
        if (!stores.has(id)) stores.set(id, new DatabaseSync(':memory:'))
        return stores.get(id)!
      },
      home,
    )
  return { open, calls, p: open(), home }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
test('demo starts behind onboarding, maintains ten drafts, blocks stale approval and persists', async () => {
  const { p, open } = fixture()
  assert.equal((await p.snapshot()).projects.length, 0)
  await p.saveProject(demo)
  const s = p.service
  const { items } = await p.snapshot()
  assert.equal(items.filter((t) => t.status === 'ready').length, 10)
  const t = items[0]
  const first = await p.poll('')
  assert.ok(first)
  assert.equal(await p.poll(first.stamp), null)
  await s.chat(t.id, t.version, 'shorter')
  assert.ok(await p.poll(first.stamp))
  await assert.rejects(s.act([{ id: t.id, version: t.version, action: 'send' }]))
  await s.act(items.slice(1, 4).map((t) => ({ id: t.id, version: t.version, action: 'resolve' })))
  const next = await open().snapshot()
  assert.equal(next.items.filter((t) => t.status === 'ready').length, 10)
  assert.equal(next.items.filter((t) => t.status === 'resolved').length, 3)
  assert.equal(next.items[0].chat.length, 2)
})
test('identity, documents, account access, explicit sharing and revocation', async (ctx) => {
  const { p, calls, open } = fixture()
  const dir = mkdtempSync(join(tmpdir(), 'guides-'))
  ctx.after(() => rmSync(dir, { recursive: true, force: true }))
  function source(name: string) {
    const d = join(dir, name)
    mkdirSync(d)
    writeFileSync(join(d, 'guide.md'), 'Retention onboarding ' + name)
    return d
  }
  const one = source('one'),
    two = source('two'),
    shared = source('common')
  symlinkSync(one, join(two, 'ignore'))
  function account(label: string, knowledgeDir: string): NewAccount {
    return {
      label,
      mode: 'gmail',
      host: label,
      department: '',
      knowledgeDir,
      key: p.grant({ email: label, refreshToken: 'private' }).handle,
    }
  }
  await p.saveProject({
    ...demo,
    provider: 'codex',
    knowledgeDir: shared,
    accounts: [account('a', one), account('b', two)],
  })
  await tick()
  const first = await p.snapshot()
  const old = first.items[0]
  assert.equal(old.draft?.body, 'Retention onboarding one')
  assert.equal(JSON.stringify(first.projects).includes('private'), false)
  await p.switchAccount(first.projectId, first.projects[0].accounts[1].id)
  await tick()
  const second = await p.snapshot()
  assert.equal(second.items[0].draft?.body, 'Retention onboarding two')
  await assert.rejects(p.service.act([{ id: old.id, version: old.version, action: 'send' }]), /disabled/)
  await p.configure({ ...second.settings, sharedDir: shared, liveWrites: true })
  await tick()
  const combined = await p.snapshot()
  assert.equal(combined.indexed, 2)
  assert.match(combined.items[0].draft!.body, /common/)
  await assert.rejects(p.service.act([{ id: old.id, version: old.version, action: 'send' }]), /changed/)
  await p.configure({ ...second.settings, liveWrites: true })
  await tick()
  const revoked = await p.snapshot()
  assert.equal(revoked.items[0].draft?.body, 'Retention onboarding two')
  await assert.rejects(
    p.service.act(
      revoked.items.map((t) => ({ id: t.id, version: t.version, action: 'send' })),
      undefined,
      (count) => {
        assert.equal(count, 3)
        return true
      },
    ),
    /Stopped/,
  )
  assert.equal(calls.length, 2)
  const reopened = await open().snapshot()
  assert.equal(reopened.settings.liveWrites, false)
  assert.deepEqual(
    reopened.items.map((i) => i.status),
    ['sent', 'uncertain', 'ready'],
  )
})

test('LiveAgent OAuth grants are one-use, bound to the exact account and never reach snapshots', async () => {
  const { p, open } = fixture()
  const host = 'https://desk.example'
  const handle = p.grantLive({
    host,
    client: 'my-client',
    access: 'example-fake-access',
    refresh: 'example-fake-refresh',
    expires: Date.now() + 3600000,
  })
  const acct: NewAccount = { mode: 'liveagent', host, key: handle, label: 'Support', department: '' }
  const input = { ...demo, provider: 'codex' as const, accounts: [acct] }
  await assert.rejects(
    p.saveProject({ ...input, accounts: [{ ...acct, host: 'https://another.example' }] }),
    /Reconnect/,
  )
  await p.saveProject(input)
  await tick()
  const state = await p.snapshot()
  assert.equal(state.settings.oauth, true)
  assert.equal(state.settings.liveWrites, false)
  assert.equal(JSON.stringify(state).includes('example-fake'), false)
  assert.equal((await open().snapshot()).settings.oauth, true)
  await assert.rejects(p.saveProject(input), /Reconnect/)
})

test('skill content stays private by department, even under a normal knowledge root', async (ctx) => {
  const { p } = fixture()
  const root = mkdtempSync(join(tmpdir(), 'inbox-skills-'))
  ctx.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'guide.md'), 'Retention onboarding summary')
  const a: NewAccount = {
    mode: 'liveagent',
    host: 'https://desk.example',
    label: 'Test',
    key: 'test',
    department: '',
    knowledgeDir: root,
  }
  await p.saveProject({ ...demo, provider: 'codex', accounts: [a] })
  await tick()
  const s = p.service
  for (const department of ['Marketing', 'Sales']) {
    s.publishSkill(root, {
      name: department.toLowerCase(),
      body: 'Retention onboarding for ' + department,
      description: 'Retention onboarding',
      department,
      audience: 'department',
    })
  }
  s.subscribeSkills(root, false, 'Marketing')
  await p.configure({ ...s.settings, key: 'new' })
  await tick()
  const state = await p.snapshot()
  assert.equal(state.indexed, 1)
  assert.deepEqual(state.skills.titles, ['marketing'])
  assert.match(state.items[0].draft!.body, /Marketing/)
  assert.doesNotMatch(state.items[0].draft!.body, /Sales/)
  s.subscribeSkills('', false, '')
  await tick()
  assert.doesNotMatch((await s.snapshot()).items[0].draft!.body, /Marketing/)
})
test('daily MCP limit persists until next UTC day without repeated tool calls', async () => {
  const { Service } = await import('../src/core/service')
  const db = new DatabaseSync(':memory:')
  let calls = 0
  const deps: Dependencies = {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: () => ({
      async testConnection() {},
      async act() {},
      async list() {
        calls++
        throw Error('MCP error -32050')
      },
    }),
    async generate() {
      throw Error('Unexpected generation')
    },
  }
  const s = new Service(db, deps)
  const host = 'https://desk.example'
  s.configure(
    {
      ...s.settings,
      host,
      mode: 'liveagent',
      provider: 'codex',
      key: JSON.stringify({ host, expires: Date.now() + 3600000, access: 'test' }),
    },
    true,
    true,
  )
  await s.sync()
  const reopened = new Service(db, deps)
  await reopened.sync()
  assert.equal(calls, 1)
  assert.match((await reopened.snapshot()).notice, /00:00 UTC/)
  db.exec('update quota set until=0')
  await reopened.sync()
  assert.equal(calls, 2)
})

test('Claude project routes generation and revision, with persistent per-inbox overrides and isolated usage', async () => {
  const paths: string[] = []
  const { p, open } = fixture(async (path, _t, _e, _chat, previous, report) => {
    paths.push(path)
    report?.(10)
    return {
      body: previous ? 'revised' : 'claude draft',
      needsInput: false,
      group: 'test',
      reason: 'test',
    }
  })
  const account: NewAccount = {
    label: 'test',
    host: 'https://demo.example',
    mode: 'liveagent',
    key: 'test',
    department: '',
  }
  await p.saveProject({
    ...demo,
    provider: 'claude',
    claudePath: process.platform === 'win32' ? 'C:/trusted/claude.exe' : '/trusted/claude',
    accounts: [account, { ...account, label: 'second', host: 'https://other.example' }],
  })
  await tick()
  const first = await p.snapshot()
  assert.equal(first.items[0].draft?.body, 'claude draft')
  await p.service.chat(first.items[0].id, first.items[0].version, 'rewrite')
  assert.equal((await p.snapshot()).items[0].draft?.body, 'revised')
  assert.deepEqual(
    paths,
    Array(4).fill(process.platform === 'win32' ? 'C:/trusted/claude.exe' : '/trusted/claude'),
  )
  assert.equal((await p.snapshot()).activity.tokens, 40)
  await assert.rejects(p.configure({ ...first.settings, claudePath: '/trusted/codex' }), /claude/)
  await p.configure({ ...first.settings, provider: 'codex' })
  await tick()
  const reopened = open()
  assert.equal((await reopened.snapshot()).settings.provider, 'codex')
  assert.equal((await reopened.snapshot()).activity.tokens, 0)
  await reopened.switchAccount(first.projectId, first.projects[0].accounts[1].id)
  await tick()
  assert.equal((await reopened.snapshot()).settings.provider, 'claude')
  assert.equal((await reopened.snapshot()).activity.tokens, 30)
})
test('unavailable Claude never sends a ticket to Codex', async () => {
  const { p } = fixture()
  await p.saveProject({
    ...demo,
    provider: 'claude',
    accounts: [
      { mode: 'liveagent', label: 'offline', host: 'https://test.example', key: 'test', department: '' },
    ],
  })
  await tick()
  const s = await p.snapshot()
  assert.equal(s.items[0].status, 'failed')
  assert.match(s.items[0].error!, /unavailable/)
  assert.equal(s.activity.drafts, 0)
})

test('Zendesk grant is bound to the exact connector and tenant, Freshdesk remains independent', async () => {
  const { p } = fixture()
  const host = 'https://example.zendesk.com'
  const key = p.grantLive(
    {
      host,
      access: 'private-access',
      refresh: 'private-refresh',
      client: 'public',
      expires: Date.now() + 3600000,
    },
    'zendesk',
  )
  const z: NewAccount = { mode: 'zendesk', host, label: 'First', department: '', key }
  await assert.rejects(p.testAccount({ ...z, mode: 'liveagent' }), /Reconnect/)
  await assert.rejects(p.testAccount({ ...z, host: 'https://other.zendesk.com' }), /Reconnect/)
  await p.testAccount(z)
  const f: NewAccount = {
    mode: 'freshdesk',
    host: 'https://team.freshdesk.com',
    label: 'Second',
    department: '',
    key: 'test',
  }
  await p.saveProject({ ...demo, provider: 'codex', accounts: [z, f] })
  await tick()
  await assert.rejects(p.testAccount(z), /Reconnect/)
  const first = await p.snapshot()
  assert.equal(first.settings.oauth, true)
  assert.equal(first.items[0].source, 'zendesk')
  assert.doesNotMatch(JSON.stringify(first.projects), /private-access|private-refresh|oauth:/)
  assert.equal(first.settings.liveWrites, false)
  await p.switchAccount(first.projectId, first.projects[0].accounts[1].id)
  await tick()
  const second = await p.snapshot()
  assert.equal(second.items[0].source, 'freshdesk')
  assert.equal(second.settings.liveWrites, false)
  await assert.rejects(p.configure({ ...second.settings, department: 'abc' }), /numeric/)
})

test('Outlook grants stay private, single-use and separate from Gmail and other Microsoft accounts', async () => {
  const { p, open } = fixture()
  const email = 'person@example.com'
  const credentials = {
    email,
    refreshToken: JSON.stringify({
      client: 'a61d1e4d-ee62-47ac-9ae0-c4af85b45875',
      email,
      access: 'microsoft-token',
      refresh: 'microsoft-refresh',
      expires: Date.now() + 3600000,
      id: '123',
    }),
  }
  const { handle } = p.grant(credentials, 'outlook')
  const acct: NewAccount = {
    mode: 'outlook',
    host: email,
    key: handle,
    label: 'Mailbox',
    department: '',
  }
  await assert.rejects(p.testAccount({ ...acct, mode: 'gmail' }), /Reconnect Gmail/)
  await assert.rejects(p.testAccount({ ...acct, host: 'other@example.com' }), /Reconnect Outlook/)
  await assert.rejects(p.testAccount({ ...acct, key: p.grant(credentials).handle }), /Reconnect Outlook/)
  await p.saveProject({ ...demo, provider: 'codex', accounts: [acct] })
  await tick()
  await assert.rejects(p.testAccount(acct), /Reconnect Outlook/)
  const s = await open().snapshot()
  assert.equal(s.settings.mode, 'outlook')
  assert.equal(s.settings.liveWrites, false)
  assert.doesNotMatch(JSON.stringify([s.settings, s.projects]), /microsoft-token|microsoft-refresh/)
  const key = p.grant(credentials, 'outlook').handle
  await p.configure({ ...s.settings, key, liveWrites: true })
  await tick()
  assert.equal((await p.snapshot()).settings.liveWrites, false)
  await assert.rejects(p.configure({ ...s.settings, key }), /Reconnect Outlook/)
})

test('archive import is bound to the selected origin, offline and reusable without a key', async (ctx) => {
  const { p, open } = fixture()
  const dir = mkdtempSync(join(tmpdir(), 'archive-project-'))
  ctx.after(() => rmSync(dir, { recursive: true, force: true }))
  const host = 'https://my-helpdesk.example.test'
  mkdirSync(join(dir, 'state'))
  writeFileSync(join(dir, 'guide.md'), 'Guides')
  writeFileSync(join(dir, 'state', 'archive.json'), JSON.stringify({ host }))
  new DatabaseSync(join(dir, 'state', 'scan.sqlite')).close()
  await assert.rejects(p.importArchive('http://my-helpdesk.example.test', dir))
  await assert.rejects(p.importArchive('https://other.example.test', dir))
  assert.equal((await p.snapshot()).projects.length, 0)
  await p.importArchive(host, dir)
  const restored = open()
  const state = await restored.snapshot()
  assert.equal(state.settings.host, host)
  assert.equal(state.settings.hasKey, false)
  assert.equal(state.settings.learnHistory, true)
  assert.equal(state.settings.liveWrites, false)
  assert.equal(state.settings.autoDraft, false)
  assert.equal(state.items.length, 0)
  assert.throws(() => restored.service.configure({ ...state.settings, liveWrites: true }))
  assert.throws(() => restored.service.configure({ ...state.settings, autoDraft: true }))
  restored.service.configure({ ...state.settings, learnHistory: false })
  assert.equal(restored.service.settings.learnHistory, false)
})

test('undo restores the saved local drafts and rejects stale or duplicate requests before editing', async () => {
  const { p } = fixture()
  await p.saveProject(demo)
  const [a, b] = (await p.snapshot()).items
  const service = p.service
  const rows: { id: string; version: number }[] = []
  for (const t of [a, b])
    rows.push({ id: t.id, version: await service.reviseSelected(t.id, t.version, 'shorter') })
  assert.throws(() => service.undoRevisions([rows[0], rows[0]]), /Duplicate/)
  assert.equal(service.undoRevisions(rows), 2)
  const current = (await p.snapshot()).items
  assert.deepEqual(current[0].draft, a.draft)
  assert.deepEqual(current[1].chat, b.chat)
  assert.throws(() => service.undoRevisions(rows))
  const v = await service.reviseSelected(a.id, current[0].version, 'warmer')
  await service.edit(a.id, v, 'manual edit')
  assert.throws(() => service.undoRevisions([{ id: a.id, version: v }]))
  assert.equal((await p.snapshot()).items[0].draft?.body, 'manual edit')
})
test('automatic guide folders are account-specific, survive restart and stay under the project root', async () => {
  const { home, p, open } = fixture()
  const inbox = (label: string): NewAccount => ({
    mode: 'gmail',
    host: label,
    label,
    department: '',
    key: p.grant({ email: label, refreshToken: 'test' }).handle,
  })
  await p.saveProject({
    ...demo,
    name: '../../Example',
    provider: 'codex',
    accounts: [inbox('first'), inbox('second')],
  })
  const state = await p.snapshot()
  const [a, b] = state.projects[0].accounts
  for (const path of [a.knowledgeDir, b.knowledgeDir, state.projects[0].knowledgeDir])
    assert.ok(path.startsWith(join(home, 'b3inbox', 'projects', 'example-')))
  assert.notEqual(a.knowledgeDir, b.knowledgeDir)
  writeFileSync(join(a.knowledgeDir, 'guide.md'), '# First')
  assert.equal((await open().snapshot()).settings.knowledgeDir, a.knowledgeDir)
  await p.switchAccount(state.projectId, b.id)
  assert.equal((await p.snapshot()).indexed, 0)
})

test('Gmail reconnect requires a fresh grant for this mailbox and disables sending', async () => {
  const { p } = fixture()
  const email = 'test@example.com'
  const grant = (address = email) =>
    p.grant({ email: address, refreshToken: 'unexposed-refresh' }).handle
  const account: NewAccount = {
    mode: 'gmail',
    label: 'Mailbox',
    host: email,
    key: grant(),
    department: '',
  }
  await p.saveProject({ ...demo, provider: 'codex', accounts: [account] })
  await tick()
  const { settings } = await p.snapshot()
  for (const key of [account.key, 'raw-key', grant('other@example.com')])
    await assert.rejects(p.configure({ ...settings, key }), /Reconnect Gmail/)
  const key = grant()
  await p.configure({ ...settings, key, liveWrites: true })
  await tick()
  assert.equal((await p.snapshot()).settings.liveWrites, false)
  await assert.rejects(p.configure({ ...settings, key }), /Reconnect Gmail/)
})
