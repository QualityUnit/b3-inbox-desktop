import { agents, binaries, type Agent } from '../agents/catalog'
import { optionalDailyLimit } from './dailyDrafts'
import { modes } from '../types'
import { DatabaseSync } from 'node:sqlite'
import { SnapshotFeed } from './feed'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import {
  realpathSync,
  mkdirSync,
  lstatSync,
  accessSync,
  constants,
  readdirSync,
  statSync,
} from 'node:fs'
import { join, delimiter, isAbsolute, resolve, sep, dirname, basename } from 'node:path'
import { z } from 'zod'
import type { Account, NewAccount, NewProject, Project, Settings, AgentInfo, Snapshot } from '../types'
import { archive } from '../knowledge/history'
import { Service, type Dependencies } from './service'
import type { Trust } from '../team/trust'

export function detectAgents(): AgentInfo[] {
  const home = homedir()
  const nvm = join(home, '.nvm/versions/node')
  const paths = [
    ...(process.env.PATH || '').split(delimiter),
    join(home, '.local/bin'),
    join(home, '.codex/bin'),
    join(home, '.opencode/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  try {
    for (const entry of readdirSync(nvm).sort().reverse()) paths.push(join(nvm, entry, 'bin'))
  } catch {}
  return Object.values(binaries).flatMap((name) => {
    for (const dir of paths.filter((d) => isAbsolute(d))) {
      const path = join(dir, process.platform === 'win32' ? name + '.exe' : name)
      try {
        accessSync(path, constants.X_OK)
        if (statSync(path).isFile()) return [{ name, path, supported: true }]
      } catch {}
    }
    return []
  })
}
const accountSchema = z.object({
  mode: z.enum(modes),
  host: z.string().trim(),
  label: z.string().trim().min(1),
  key: z.string(),
  dailyDraftLimit: optionalDailyLimit,
  target: z.number().int().min(0).max(100).optional(),
  department: z.string().trim(),
  knowledgeDir: z.string().trim().optional(),
})
const projectSchema = z.object({
  name: z.string().trim().min(1),
  knowledgeDir: z.string().trim().default(''),
  provider: z.enum(['demo', ...agents]),
  codexPath: z.string(),
  kiroPath: z.string().trim().optional(),
  geminiPath: z.string().trim().optional(),
  opencodePath: z.string().trim().optional(),
  claudePath: z.string().optional(),
  id: z.string().optional(),
  accounts: z.array(accountSchema).min(1).max(25),
})
// Compare whole directories, including nested sources and aliases via symlinks.
// Resolve existing ancestors even when the final directory has not been created.
function canonical(path: string) {
  let dir = resolve(path)
  const missing: string[] = []
  while (!lstatSync(dir, { throwIfNoEntry: false })) {
    if (dirname(dir) === dir) throw Error('Knowledge folder unavailable.')
    missing.unshift(basename(dir))
    dir = dirname(dir)
  }
  const normalized = join(realpathSync(dir), ...missing).normalize('NFC')
  const value = process.platform === 'linux' ? normalized : normalized.toLowerCase()
  return value.endsWith(sep) ? value : value + sep
}
function folders(project: Project) {
  return [
    project.knowledgeDir,
    ...project.accounts.flatMap((a) => [a.knowledgeDir, a.sharedDir]),
  ].filter((v): v is string => !!v)
}
type Selection = { projectId: string; accountId: string }
export class Projects {
  private agents = detectAgents()
  private catalog: Project[] = []
  private scope = ''
  private generation = 0
  private selections = new Map<string, Selection>()
  private stores = new Map<string, DatabaseSync>()
  get workspaceId() {
    return this.scope
  }
  private get projects() {
    return this.catalog.filter((p) => (p.workspaceId ?? '') === this.scope)
  }
  private permitted() {
    const v = this.deps.organizations?.view()
    return v?.signedIn && v.permissions?.desktop && v.organizations.some((o) => o.id === v.selected)
      ? v.selected
      : undefined
  }
  get personalProjects() {
    this.checkScope()
    return this.permitted()
      ? this.catalog
          .filter((p) => !p.workspaceId)
          .map((p) => ({ id: p.id, name: p.name, accounts: p.accounts.length }))
      : []
  }
  private unlocked() {
    if (this.deps.organizations?.privacy().locked) throw Error('Unlock b3.inbox first.')
  }
  private checkScope(scope = this.scope) {
    this.unlocked()
    if (scope !== '' && (!scope || scope !== this.permitted()))
      throw Error('Sign in to this organization with desktop access.')
  }
  private store(id: string) {
    const cached = this.stores.get(id)
    if (cached) return cached
    const db = this.storage(id)
    this.stores.set(id, db)
    return db
  }
  private sharing(id: string) {
    const db = this.store(id)
    if (!db.prepare("select 1 from sqlite_master where type='table' and name='team'").get()) return
    const row = db.prepare('select cipher from team where id=1').get()
    if (!row) return
    const credential = this.deps.decrypt(String(row.cipher))
    if (!credential.startsWith('b3:')) return { workspace: '' }
    const binding = JSON.parse(credential.slice(3)).binding
    if (binding === undefined) return { workspace: '' }
    return {
      workspace: z
        .string()
        .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/)
        .parse(binding?.workspace),
    }
  }
  // Old profiles may contain a mix of personal and organization-bound accounts
  // under one project. Inspect only persisted team bindings, before opening any Service.
  private migrate(p: Project, active: string) {
    const groups = new Map<string, Account[]>()
    for (const a of p.accounts) {
      const org = this.sharing(a.id)?.workspace ?? ''
      const group = groups.get(org) ?? []
      group.push(a)
      groups.set(org, group)
    }
    const original =
      [...groups].find(([, as]) => as.some((a) => a.id === active))?.[0] ?? groups.keys().next().value
    return [...groups].map(([org, accounts]) => ({
      ...p,
      accounts,
      id: org === original ? p.id : randomUUID(),
      workspaceId: org || undefined,
      knowledgeDir: groups.size > 1 ? '' : p.knowledgeDir,
    }))
  }
  private checkFolders(dirs: string[], scope: string, except = new Set<string>()) {
    const others = this.catalog.filter((p) => (p.workspaceId ?? '') !== scope && !except.has(p.id))
    if (!others.length) return
    const requested = dirs.filter(Boolean).map(canonical)
    if (!requested.length) return
    for (const dir of others.flatMap(folders)) {
      const path = canonical(dir)
      if (requested.some((x) => x.startsWith(path) || path.startsWith(x)))
        throw Error(
          'This knowledge folder overlaps another workspace. Choose a separate folder or move the related projects together.',
        )
    }
  }
  private projectId = ''
  private accountId = ''
  private handles = new Map<
    string,
    {
      email: string
      refreshToken: string
      expires: number
      mode: 'liveagent' | 'zendesk' | 'outlook' | 'gmail'
    }
  >()
  suspend() {
    this.generation++
    this.handles.clear()
    this.blank.setActive(false)
    for (const service of this.services.values()) service.setActive(false)
    this.projectId = this.accountId = ''
  }
  resume(signInWorkspace?: string) {
    this.unlocked()
    if (signInWorkspace) this.checkScope(signInWorkspace)
    const row = this.db.prepare('select data from workspace where id=1').get()
    if (!row) {
      if (signInWorkspace) this.openScope(signInWorkspace)
      return
    }
    const data = JSON.parse(String(row.data))
    const projects: Project[] = data.projects
    const ids = projects.flatMap((p) => p.accounts.map((a) => a.id))
    if (new Set(ids).size !== ids.length || new Set(projects.map((p) => p.id)).size !== projects.length)
      throw Error('Duplicate local project or account.')
    this.catalog = projects
      .filter(
        (p) => !this.production || (p.provider !== 'demo' && p.accounts.every((a) => a.mode !== 'demo')),
      )
      .flatMap((p) => (data.scopeVersion === 1 ? [p] : this.migrate(p, data.accountId)))
    const prior = this.catalog.find((p) => p.id === data.projectId)
    this.selections = new Map(Object.entries(data.selections ?? {}))
    if (prior)
      this.selections.set(prior.workspaceId ?? '', { projectId: prior.id, accountId: data.accountId })
    const requested = signInWorkspace ?? data.workspaceId ?? prior?.workspaceId ?? ''
    this.openScope(requested && requested !== this.permitted() ? (this.permitted() ?? '') : requested)
  }
  refreshScope() {
    this.unlocked()
    if (this.scope && this.scope !== this.permitted()) this.openScope(this.permitted() ?? '')
  }
  selectWorkspace(id: string) {
    this.checkScope(id)
    if (id !== this.scope) this.openScope(id)
  }
  private openScope(id: string, target = this.selections.get(id)) {
    this.checkScope(id)
    const candidates = this.catalog.filter((p) => (p.workspaceId ?? '') === id)
    const project = candidates.find((p) => p.id === target?.projectId) ?? candidates[0]
    const account = project?.accounts.find((a) => a.id === target?.accountId) ?? project?.accounts[0]
    this.suspend()
    if (id !== this.scope) {
      this.scope = id
      // An empty workspace must never expose the last workspace's device or policy.
      this.blank = new Service(new DatabaseSync(':memory:'), this.dependencies())
    }
    if (project && account) this.activate(project.id, account.id)
    else {this.blank.setActive(true);this.persist()}
  }
  movePersonalProjects(ids: string[], workspaceId: string) {
    this.checkScope()
    if (!workspaceId || (this.scope && this.scope !== workspaceId))
      throw Error('Select the destination organization first.')
    this.checkScope(workspaceId)
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)
      throw Error('Choose personal projects to move.')
    const selected = new Set(ids)
    const moving = ids.map((id) => {
      const project = this.catalog.find((p) => p.id === id && !p.workspaceId)
      if (!project) throw Error('Choose a personal project.')
      for (const a of project.accounts) {
        if (this.services.get(a.id)?.resetBlocked) throw Error('Wait for background work to finish.')
        if (this.sharing(a.id)) throw Error('Disconnect team sharing before moving a project.')
      }
      this.checkFolders(folders(project), workspaceId, selected)
      return project
    })
    const project = moving.find((p) => p.id === this.projectId) ?? moving[0]
    const account = project.accounts.find((a) => a.id === this.accountId) ?? project.accounts[0]
    // A cached service carries a device identity and policy. Re-open moved databases
    // under the destination's trust, including when moving from the destination UI.
    const invalidate = () => {
      for (const p of moving)
        for (const a of p.accounts) {
          this.services.get(a.id)?.setActive(false)
          this.services.delete(a.id)
        }
    }
    invalidate()
    const previous = this.catalog
    this.catalog = previous.map((p) => (selected.has(p.id) ? { ...p, workspaceId } : p))
    try {
      this.openScope(workspaceId, { projectId: project.id, accountId: account.id })
    } catch (error) {
      invalidate()
      this.catalog = previous
      this.suspend()
      this.resume()
      throw error
    }
  }
  dropExpiredOrganizations() {
    if (this.deps.organizations?.privacy().locked) return
    this.refreshScope()
    for (const p of this.projects)
      for (const a of p.accounts) this.services.get(a.id)?.dropExpiredOrganization()
  }
  get resetBlocked() {
    return this.blank.resetBlocked || [...this.services.values()].some((s) => s.resetBlocked)
  }
  private services = new Map<string, Service>()
  private blank: Service
  constructor(
    private db: DatabaseSync,
    private deps: Dependencies,
    private storage: (id: string) => DatabaseSync,
    private home = homedir(),
    private production = false,
    private trustFor?: (id: string) => Trust,
  ) {
    db.exec('create table if not exists workspace(id integer primary key,data text)')
    this.blank = new Service(new DatabaseSync(':memory:'), this.dependencies())
    if (!deps.organizations?.privacy().locked) this.resume()
  }
  private get trust() {
    return this.trustFor ? this.trustFor(this.scope) : this.deps.trust
  }
  private dependencies(): Dependencies {
    return { ...this.deps, trust: this.trust, organizationId:this.scope }
  }
  get activeId() {
    return this.accountId
  }
  get connected() {
    return (
      !!this.accountId &&
      !this.deps.organizations?.privacy().locked &&
      (!this.scope || this.scope === this.permitted())
    )
  }
  get service() {
    return this.connected ? (this.services.get(this.accountId) ?? this.blank) : this.blank
  }
  private persist() {
    if (this.projectId)
      this.selections.set(this.scope, { projectId: this.projectId, accountId: this.accountId })
    this.db.prepare('insert or replace into workspace values(1,?)').run(
      JSON.stringify({
        scopeVersion: 1,
        workspaceId: this.scope,
        selections: Object.fromEntries(this.selections),
        projects: this.catalog,
        projectId: this.projectId,
        accountId: this.accountId,
      }),
    )
  }
  private activate(projectId: string, accountId: string) {
    this.checkScope()
    const project = this.projects.find((p) => p.id === projectId)
    if (!project?.accounts.some((a) => a.id === accountId)) throw Error('Unknown account')
    const sharing = this.sharing(accountId)
    if (sharing && sharing.workspace !== this.scope)
      throw Error('This account belongs to a different workspace.')
    this.checkFolders(folders(project), this.scope)
    if (!this.services.has(accountId))
      this.services.set(accountId, new Service(this.store(accountId), this.dependencies()))
    this.generation++
    this.service.setActive(false)
    this.projectId = projectId
    this.accountId = accountId
    this.service.setActive(true)
    this.persist()
  }
  async switchAccount(projectId: string, accountId: string) {
    this.service.settings.liveWrites = false
    this.activate(projectId, accountId)
    void this.service.start().catch(() => {})
  }
  private readonly feed = new SnapshotFeed()
  async poll(previous: string) {
    return this.feed.poll(previous, await this.snapshot())
  }
  async snapshot(): Promise<Snapshot> {
    this.checkScope()
    const generation = this.generation
    const { projects, projectId, accountId, agents } = this
    const state = await this.service.snapshot()
    this.checkScope()
    if (generation !== this.generation) throw Error('Workspace changed. Refresh the inbox.')
    return {
      ...state,
      workspaceId: this.scope,
      personalProjects: this.personalProjects,
      projects,
      projectId,
      accountId,
      agents,
      security: this.trust?.status(),
      privateGmail: process.env.B3_PRIVATE_GMAIL_FILE !== undefined,
      gmailConfigured: !!process.env.GMAIL_CLIENT_ID || !!this.deps.hasGoogleClient?.(),
      outlookConfigured: !!process.env.OUTLOOK_CLIENT_ID?.trim(),
      zendeskOAuth: !!process.env.ZENDESK_CLIENT_ID?.trim(),
    }
  }
  grant(auth: { email: string; refreshToken: string }, mode: 'gmail' | 'outlook' = 'gmail') {
    const handle = randomUUID()
    this.handles.set(handle, { ...auth, mode, expires: Date.now() + 30 * 60_000 })
    return { email: auth.email, handle }
  }
  grantLive(auth: import('../connectors/liveOAuth').Grant, mode: 'liveagent' | 'zendesk' = 'liveagent') {
    const handle = 'oauth:' + randomUUID()
    this.handles.set(handle, {
      email: auth.host,
      mode,
      refreshToken: JSON.stringify(auth),
      expires: Date.now() + 1800000,
    })
    return handle
  }
  private credential(a: NewAccount) {
    if ((a.mode === 'liveagent' || a.mode === 'zendesk') && a.key.startsWith('oauth:')) {
      const data = this.handles.get(a.key)
      if (!data || data.mode !== a.mode || data.email !== a.host || data.expires < Date.now())
        throw Error(a.mode === 'zendesk' ? 'Reconnect to Zendesk.' : 'Reconnect to LiveAgent.')
      return data.refreshToken
    }
    if (a.mode === 'zendesk' && process.env.ZENDESK_CLIENT_ID?.trim())
      throw Error('Connect with Zendesk.')
    if (a.mode === 'gmail' || a.mode === 'outlook') {
      const grant = this.handles.get(a.key)
      if (!grant || grant.mode !== a.mode || grant.email !== a.host || grant.expires < Date.now())
        throw Error(a.mode === 'outlook' ? 'Reconnect Outlook.' : 'Reconnect Gmail.')
      return grant.refreshToken
    }
    return a.mode === 'demo' ? '' : a.key.trim()
  }
  async testAccount(a: NewAccount) {
    const clean = accountSchema.parse(a)
    if (clean.mode === 'zendesk' && clean.key.startsWith('oauth:')) {
      const auth = JSON.parse(this.credential(clean))
      return this.deps
        .connect(clean.host, JSON.stringify({ accessToken: auth.access }), clean.mode)
        .testConnection(clean.department)
    }
    if (clean.mode === 'liveagent' && clean.key.startsWith('oauth:')) {
      const grant = JSON.parse(this.credential(clean))
      return this.deps
        .connect(clean.host, '', 'liveagent', { endpoint: clean.host + '/api/mcp', token: grant.access })
        .testConnection(clean.department)
    }
    if (clean.mode !== 'demo')
      await this.deps
        .connect(clean.host, this.credential(clean), clean.mode)
        .testConnection(clean.department)
  }
  async importArchive(origin: string, folder: string) {
    this.checkScope()
    const url = new URL(origin)
    if (url.protocol !== 'https:' || url.href !== url.origin + '/' || !isAbsolute(folder))
      throw Error('Use an HTTPS account origin and an absolute knowledge folder.')
    const host = url.origin
    if (!archive({ mode: 'liveagent', host, department: '', knowledgeDir: folder, learnHistory: true }))
      throw Error('Choose a matching historical archive.')
    for (const project of this.projects) {
      const account = project.accounts.find(
        (a) => a.mode === 'liveagent' && a.host === host && a.knowledgeDir === folder && !a.department,
      )
      if (!account) continue
      this.activate(project.id, account.id)
      this.service.configure({
        ...this.service.settings,
        learnHistory: true,
        liveWrites: false,
        autoDraft: false,
      })
      return
    }
    await this.addProject(
      {
        name: url.hostname,
        provider: 'codex',
        codexPath: this.agents.find((a) => a.name === 'codex')?.path || 'codex',
        knowledgeDir: folder,
        accounts: [
          {
            label: url.hostname,
            host,
            department: '',
            mode: 'liveagent',
            key: '',
            knowledgeDir: folder,
          },
        ],
      },
      true,
    )
  }
  async saveProject(input: NewProject) {
    return this.addProject(input, false)
  }
  private defaultGuides(project: Project, account?: string) {
    const slug =
      project.name
        .normalize('NFKD')
        .replace(/[^a-zA-Z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40)
        .toLowerCase() || 'project'
    if (!/^[a-zA-Z0-9-]+$/.test(project.id)) throw Error('Invalid project ID.')
    let dir = this.home
    for (const segment of ['b3inbox', 'projects', slug + '-' + project.id, account || 'shared']) {
      dir = join(dir, segment)
      const info = lstatSync(dir, { throwIfNoEntry: false })
      if (!info) mkdirSync(dir, { mode: 0o700 })
      else if (!info.isDirectory() || info.isSymbolicLink() || account === segment)
        throw Error('Choose a different knowledge folder. The default location is unavailable.')
    }
    return dir
  }
  private async addProject(input: NewProject, archiveOnly: boolean) {
    this.checkScope()
    const { accounts, id, ...fields } = projectSchema.parse(input)
    if (this.production && (fields.provider === 'demo' || accounts.some((a) => a.mode === 'demo')))
      throw Error('Choose a connected inbox and an AI agent.')
    const existing = this.projects.find((p) => p.id === id)
    if (id && !existing) throw Error('Unknown project')
    const project: Project = existing ?? {
      ...fields,
      workspaceId: this.scope || undefined,
      id: randomUUID(),
      accounts: [],
    }
    const keys = accounts.map((a) => this.credential(a))
    if (!existing && !project.knowledgeDir && accounts.some((a) => a.mode !== 'demo'))
      project.knowledgeDir = this.defaultGuides(project)
    this.checkFolders([project.knowledgeDir, ...accounts.map((a) => a.knowledgeDir ?? '')], this.scope)
    const added: Account[] = []
    for (const a of accounts) {
      const accountId = randomUUID()
      const service = new Service(this.store(accountId), this.dependencies())
      const knowledgeDir =
        a.knowledgeDir || (a.mode === 'demo' ? '' : this.defaultGuides(project, accountId))
      const { mode, label, host, department } = a
      this.checkFolders([knowledgeDir], this.scope)
      service.configure(
        {
          ...service.settings,
          mode,
          department,
          host,
          knowledgeDir,
          provider: mode === 'demo' ? 'demo' : fields.provider,
          codexPath: fields.codexPath,
          claudePath: fields.claudePath,
          kiroPath: fields.kiroPath,
          geminiPath: fields.geminiPath,
          opencodePath: fields.opencodePath,
          key: keys[added.length],
          dailyDraftLimit: a.dailyDraftLimit,
          target: a.target ?? service.settings.target,
          ...(archiveOnly ? { learnHistory: true, autoDraft: false } : {}),
        },
        true,
        (mode === 'liveagent' || mode === 'zendesk') && a.key.startsWith('oauth:'),
      )
      added.push({ mode, label, host: service.settings.host, department, knowledgeDir, id: accountId })
      this.services.set(accountId, service)
    }
    for (const a of accounts)
      if (a.mode === 'gmail' || a.mode === 'outlook' || a.key.startsWith('oauth:'))
        this.handles.delete(a.key)
    if (!existing) this.catalog.push(project)
    project.accounts.push(...added)
    await this.switchAccount(project.id, added[0].id)
  }
  private choices(account: string) {
    if (!this.connected || account !== this.activeId) throw Error('Account changed.')
    const settings = this.service.settings
    if (settings.mode === 'demo') return []
    const policy = this.trust?.policy()
    this.agents = detectAgents()
    return agents.flatMap((id) => {
      if (policy && !policy.providers.includes(id)) return []
      const saved = settings[`${id}Path`]
      const found = this.agents.find((a) => a.name === binaries[id] && a.supported)?.path
      const path = saved && saved !== binaries[id] ? saved : found
      return path ? [{ id, path }] : []
    })
  }
  providerChoices(account: string) {
    return this.choices(account).map((choice) => choice.id)
  }
  async switchProvider(
    account: string,
    id: Agent,
    check: (provider: Agent, path: string) => Promise<void>,
  ) {
    const option = this.choices(account).find((o) => o.id === id)
    if (!option) throw Error('Agent unavailable or blocked by company policy.')
    const service = this.service,
      before = service.settings
    if (id === before.provider) return
    await check(id, option.path)
    if (this.activeId !== account || this.service !== service || before !== service.settings)
      throw Error('Account settings changed. Choose the provider again.')
    service.switchProvider(id, option.path)
  }
  async configure(s: Settings & { key?: string }) {
    this.checkScope()
    this.checkFolders([s.knowledgeDir?.trim(), s.sharedDir?.trim() ?? ''], this.scope)
    const project = this.projects.find((p) => p.id === this.projectId)!
    const a = project.accounts.find((a) => a.id === this.accountId)!
    if (s.host !== a.host || s.mode !== a.mode)
      throw Error('Add a new account to change the connection.')
    if (
      s.mode === 'zendesk' &&
      process.env.ZENDESK_CLIENT_ID?.trim() &&
      s.key &&
      !s.key.startsWith('oauth:')
    )
      throw Error('Connect with Zendesk.')
    if ((s.mode === 'outlook' || s.mode === 'gmail') && s.key) {
      const key = this.credential({ ...a, key: s.key })
      this.service.configure({ ...s, key, liveWrites: false })
      this.handles.delete(s.key)
    } else if ((s.mode === 'liveagent' || s.mode === 'zendesk') && s.key?.startsWith('oauth:')) {
      const key = this.credential({ ...a, key: s.key })
      this.service.configure({ ...s, key, liveWrites: false, mcpUrl: undefined }, false, true)
      this.handles.delete(s.key)
    } else this.service.configure(s)
    a.sharedDir = this.service.settings.sharedDir
    a.department = this.service.settings.department
    a.knowledgeDir = this.service.settings.knowledgeDir
    this.persist()
  }
}
