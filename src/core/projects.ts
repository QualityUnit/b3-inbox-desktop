import { agents, binaries, type Agent } from '../agents/catalog'
import { optionalDailyLimit } from './dailyDrafts'
import { modes } from '../types'
import { DatabaseSync } from 'node:sqlite'
import { SnapshotFeed } from './feed'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { mkdirSync, lstatSync, accessSync, constants, readdirSync, statSync } from 'node:fs'
import { join, delimiter, isAbsolute } from 'node:path'
import { z } from 'zod'
import type { Account, NewAccount, NewProject, Project, Settings, AgentInfo, Snapshot } from '../types'
import { archive } from '../knowledge/history'
import { Service, type Dependencies } from './service'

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
export class Projects {
  private agents = detectAgents()
  private projects: Project[] = []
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
  ) {
    db.exec('create table if not exists workspace(id integer primary key,data text)')
    this.blank = new Service(new DatabaseSync(':memory:'), deps)
    const row = db.prepare('select data from workspace where id=1').get()
    if (row) {
      const data = JSON.parse(String(row.data))
      this.projects = data.projects
      this.activate(data.projectId, data.accountId)
    }
  }
  get activeId() {
    return this.accountId
  }
  get connected() {
    return !!this.accountId
  }
  get service() {
    return this.services.get(this.accountId) ?? this.blank
  }
  private persist() {
    this.db.prepare('insert or replace into workspace values(1,?)').run(
      JSON.stringify({
        projects: this.projects,
        projectId: this.projectId,
        accountId: this.accountId,
      }),
    )
  }
  private activate(projectId: string, accountId: string) {
    const project = this.projects.find((p) => p.id === projectId)
    if (!project?.accounts.some((a) => a.id === accountId)) throw Error('Unknown account')
    if (!this.services.has(accountId))
      this.services.set(accountId, new Service(this.storage(accountId), this.deps))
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
    const { projects, projectId, accountId, agents } = this
    return {
      ...(await this.service.snapshot()),
      projects,
      projectId,
      accountId,
      agents,
      security: this.deps.trust?.status(),
      gmailConfigured:
        !!process.env.GMAIL_CLIENT_ID ||
        !!this.deps.hasGoogleClient?.(),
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
    const { accounts, id, ...fields } = projectSchema.parse(input)
    const existing = this.projects.find((p) => p.id === id)
    if (id && !existing) throw Error('Unknown project')
    const project: Project = existing ?? { ...fields, id: randomUUID(), accounts: [] }
    const keys = accounts.map((a) => this.credential(a))
    if (!existing && !project.knowledgeDir && accounts.some((a) => a.mode !== 'demo'))
      project.knowledgeDir = this.defaultGuides(project)
    const added: Account[] = []
    for (const a of accounts) {
      const accountId = randomUUID()
      const service = new Service(this.storage(accountId), this.deps)
      const knowledgeDir =
        a.knowledgeDir || (a.mode === 'demo' ? '' : this.defaultGuides(project, accountId))
      const { mode, label, host, department } = a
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
    if (!existing) this.projects.push(project)
    project.accounts.push(...added)
    await this.switchAccount(project.id, added[0].id)
  }
  private choices(account: string) {
    if (!this.connected || account !== this.activeId) throw Error('Account changed.')
    const settings = this.service.settings
    if (settings.mode === 'demo') return []
    const policy = this.deps.trust?.policy()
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
