import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Projects } from '../src/core/projects'
import { Trust } from '../src/team/trust'
import { Accounts } from '../src/storage/accounts'
import type { Organizations } from '../src/core/organizations'
import type { Dependencies } from '../src/core/service'
import type { NewProject } from '../src/types'
import { randomUUID } from 'node:crypto'

function project(name: string, folder = ''): NewProject {
  return {
    name,
    provider: 'codex',
    codexPath: 'codex',
    knowledgeDir: folder,
    accounts: [
      {
        label: 'local-only-' + name,
        mode: 'liveagent',
        host: 'https://' + name + '.example',
        department: '',
        key: 'test-key',
        target: 0,
      },
    ],
  }
}
const cipher = {
  encrypt: (s: string) => Buffer.from(s).toString('base64'),
  decrypt: (s: string) => Buffer.from(s, 'base64').toString(),
}
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'b3-project-scopes-'))
  const db = new DatabaseSync(':memory:')
  const stores = new Map<string, DatabaseSync>()
  const opened: string[] = []
  const auth = { locked: false, desktop: true, selected: 'alpha' }
  const deps: Dependencies = {
    ...cipher,
    organizations: {
      privacy: () => ({ locked: auth.locked }),
      view: () => ({
        signedIn: !!auth.selected,
        selected: auth.selected,
        organizations: [{ id: 'alpha' }, { id: 'beta' }],
        permissions: { desktop: auth.desktop },
      }),
    } as unknown as Organizations,
    connect: () => ({
      async testConnection() {},
      async list() {
        return []
      },
      async act() {
        throw Error('Unexpected send')
      },
    }),
    async generate() {
      throw Error('Unexpected draft')
    },
  }
  const registry = new Accounts(db, home, cipher)
  function account(id: string) {
    opened.push(id)
    if (!stores.has(id)) stores.set(id, registry.open(id))
    return stores.get(id)!
  }
  const identities = new Map<string, Trust>()
  function trustFor(id: string) {
    if (!identities.has(id)) identities.set(id, new Trust(db, cipher, id))
    return identities.get(id)!
  }
  const open = () => new Projects(db, deps, account, home, true, trustFor)
  t.after(() => {
    for (const store of stores.values()) store.close()
    db.close()
    rmSync(home, { force: true, recursive: true })
  })
  return { db, home, auth, open, account, opened, projects: open() }
}
const idle = () => new Promise<void>((done) => setImmediate(done))
test('a local move retains encrypted account storage and survives lock, restart and organization switches', async (t) => {
  const { projects: p, open, auth, opened } = fixture(t)
  await p.saveProject(project('personal'))
  await idle()
  const one = await p.snapshot()
  await p.saveProject(project('second'))
  await idle()
  const two = await p.snapshot()
  const files = opened.slice()
  assert.throws(() => p.movePersonalProjects([one.projectId], 'beta'), /desktop access/)
  assert.throws(() => p.movePersonalProjects([one.projectId, 'invalid'], 'alpha'), /personal project/)
  assert.equal(p.workspaceId, '')
  await p.switchAccount(one.projectId, one.accountId)
  await idle()
  const originalService = p.service
  const stale = p.snapshot()
  p.movePersonalProjects([one.projectId], 'alpha')
  await assert.rejects(stale, /Workspace changed/)
  const alpha = await p.snapshot()
  assert.deepEqual(opened, files)
  assert.notEqual(p.service, originalService)
  assert.notEqual(alpha.security!.device.id, one.security!.device.id)
  assert.equal(alpha.accountId, one.accountId)
  assert.equal(alpha.settings.host, 'https://personal.example')
  assert.equal(alpha.settings.liveWrites, false)
  assert.equal(alpha.team.url, '')
  assert.equal(alpha.workspaceId, 'alpha')
  assert.equal(alpha.projects.length, 1)
  assert.deepEqual(alpha.personalProjects, [{ id: two.projectId, name: 'second', accounts: 1 }])
  assert(!JSON.stringify(alpha).includes('local-only-second'))
  await assert.rejects(p.switchAccount(two.projectId, two.accountId), /Unknown/)
  await assert.rejects(p.saveProject({ ...project('other'), id: two.projectId }), /Unknown/)
  auth.locked = true
  p.suspend()
  assert(!p.connected)
  await assert.rejects(p.snapshot(), /Unlock/)
  assert.throws(() => p.selectWorkspace(''), /Unlock/)
  opened.length = 0
  const resumed = open()
  assert.deepEqual(opened, [])
  auth.locked = false
  resumed.resume()
  assert.equal(resumed.activeId, one.accountId)
  assert.deepEqual(opened, [one.accountId])
  auth.selected = 'beta'
  assert.equal(resumed.connected, false)
  await assert.rejects(resumed.snapshot(), /desktop access/)
  resumed.refreshScope()
  assert.equal(resumed.workspaceId, 'beta')
  assert.equal(resumed.connected, false)
  const empty = await resumed.snapshot()
  assert.equal(empty.projects.length, 0)
  assert.notEqual(empty.security!.device.id, alpha.security!.device.id)
  assert.notEqual(empty.security!.device.id, one.security!.device.id)
  await resumed.saveProject({ ...project('third'), workspaceId: 'alpha' } as NewProject)
  await idle()
  const beta = await resumed.snapshot()
  assert.equal(beta.projects[0].workspaceId, 'beta')
  assert.notEqual(beta.accountId, one.accountId)
  assert(!JSON.stringify(beta).includes('personal.example'))
  resumed.selectWorkspace('')
  assert.equal(resumed.activeId, two.accountId)
  assert.equal((await resumed.snapshot()).security!.device.id, one.security!.device.id)
  assert.throws(() => resumed.selectWorkspace('alpha'), /desktop access/)
  auth.desktop = false
  assert.throws(() => resumed.movePersonalProjects([two.projectId], 'beta'), /desktop access/)
  assert.deepEqual(resumed.personalProjects, [])
})
test('overlapping sources and persisted sharing block partial moves without changing ownership', async (t) => {
  const { home, projects: p, account } = fixture(t)
  const dir = join(home, 'guides'),
    child = join(dir, 'sub')
  mkdirSync(child, { recursive: true })
  await p.saveProject(project('one', dir))
  await idle()
  const first = await p.snapshot()
  await p.saveProject(project('two', child))
  await idle()
  const second = await p.snapshot()
  assert.throws(() => p.movePersonalProjects([first.projectId], 'alpha'), /overlaps/)
  const both = [first.projectId, second.projectId]
  const store = account(second.accountId)
  store
    .prepare('insert into team values(1,?,?,?)')
    .run('https://team.example', 'dept', cipher.encrypt('manual'))
  assert.throws(() => p.movePersonalProjects(both, 'alpha'), /Disconnect team/)
  assert.equal((await p.snapshot()).projects.length, 2)
  store.exec('delete from team')
  p.movePersonalProjects(both, 'alpha')
  assert.equal((await p.snapshot()).projects.length, 2)
  assert.equal(p.activeId, second.accountId)
  p.selectWorkspace('')
  assert.equal(p.connected, false)
  const alias = join(home, 'guide-link')
  symlinkSync(dir, alias, 'junction')
  await assert.rejects(p.saveProject(project('bad', join(alias, 'sub', 'more'))), /overlaps/)
  await p.saveProject(project('ok'))
  await idle()
  await assert.rejects(p.configure({ ...p.service.settings, sharedDir: dir }), /overlaps/)
})
test('legacy organization bindings are never treated as personal, even inside mixed projects', async (t) => {
  const { projects: p, account, db, auth, open } = fixture(t)
  const input = project('personal')
  input.accounts.push(project('bound').accounts[0])
  await p.saveProject(input)
  await idle()
  const first = await p.snapshot()
  const bound = first.projects[0].accounts[1].id
  const shared = account(bound)
  shared
    .prepare('insert into team values(1,?,?,?)')
    .run(
      'https://sync.b3inbox.com',
      'Support',
      cipher.encrypt('b3:' + JSON.stringify({ binding: { workspace: 'alpha' } })),
    )
  db.prepare('update workspace set data=? where id=1').run(
    JSON.stringify({ projects: first.projects, projectId: first.projectId, accountId: first.accountId }),
  )
  auth.selected = 'beta'
  const restored = open()
  const state = await restored.snapshot()
  assert.equal(state.projects.length, 1)
  assert.equal(state.projects[0].accounts.length, 1)
  assert(!JSON.stringify(state).includes('bound.example'))
  assert.equal(state.projects[0].accounts[0].id, first.accountId)
  restored.dropExpiredOrganizations()
  assert(shared.prepare('select 1 from team').get())
  const previous = JSON.parse(String(db.prepare('select data from workspace').get()?.data))
  assert.equal(
    previous.projects.find((p: { workspaceId?: string }) => p.workspaceId === 'alpha').accounts[0].id,
    bound,
  )
})
test('registered account files cannot be silently replaced with a fresh empty database', (t) => {
  const { home, db } = fixture(t)
  const id = randomUUID(),
    accounts = new Accounts(db, home, cipher)
  accounts.open(id).close()
  unlinkSync(join(home, id + '.sqlite'))
  assert.throws(() => accounts.open(id), /Missing account database/)
})
