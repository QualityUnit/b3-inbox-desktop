import type { Attachment } from './agents/attachment'
import type { Agent } from './agents/catalog'
export const modes = [
  'demo',
  'liveagent',
  'gmail',
  'zendesk',
  'freshdesk',
  'outlook',
  'jira',
  'freshservice',
  'intercom',
  'helpscout',
] as const
export type InboxMode = (typeof modes)[number]
export interface Message {
  discussion?: boolean
  draftChange?: 'updated' | 'review' | 'unchanged'
  provider?: Settings['provider']
  role: 'customer' | 'agent' | 'note' | 'user' | 'assistant'
  text: string
  at?: string
}
export interface Ticket {
  summaryOnly?: boolean
  issueKey?: string
  messageId?: string
  conversationNumber?: number
  id: string
  subject: string
  customer: string
  department: string
  updatedAt: string
  messages: Message[]
  revision: string
  source: InboxMode
}
export type KnowledgeQuery = { query: string; mode: 'hybrid' | 'syntax' | 'vector'; added: number }
export interface Evidence {
  title: string
  text: string
  path: string
}
export interface Draft {
  body: string
  reason: string
  group: string
  needsInput: boolean
}
export interface Item extends Ticket {
  outcome?: { kind: import('./core/ticketActions').ActionName; until?: string }
  previewOnly?: boolean
  localChangedAt?: number
  status:
    | 'queued'
    | 'preparing'
    | 'ready'
    | 'review'
    | 'failed'
    | 'resolved'
    | 'sent'
    | 'sending'
    | 'uncertain'
  draft?: Draft
  searches?: KnowledgeQuery[]
  evidence: Evidence[]
  chat: Message[]
  error?: string
  version: number
}
export interface Settings {
  parallelDrafts?: 1 | 2
  retentionMonths?: number
  oauth?: boolean
  learnHistory?: boolean
  indexPrimary?: boolean
  historyMonths?: number
  historyFrom?: string
  historyTo?: string
  guideTypes?: ('md' | 'txt')[]
  autoDraft?: boolean
  mcpUrl?: string
  sharedDir?: string
  mode: InboxMode
  host: string
  hasKey: boolean
  department: string
  knowledgeDir: string
  provider: 'demo' | Agent
  target: number
  dailyDraftLimit?: number
  codexPath: string
  claudePath?: string
  kiroPath?: string
  geminiPath?: string
  opencodePath?: string
  liveWrites: boolean
}
export interface Snapshot {
  actionUsage?: Record<string, number>
  departmentNames?: Record<string, string>
  autoDraftsToday?: number
  protectedAccount?: boolean
  storageFolder?: string
  localStorageMode?: 'sql' | 'files'
  discussionUsage?: { turns: number; tokens: number; measured: number }
  activity: { drafts: number; revisions: number; tokens: number; measured: number }
  items: Item[]
  settings: Settings
  notice: string
  schedules: import('./core/tasks').Schedule[]
  history: ReturnType<import('./knowledge/history').History['summary']>
  indexed: number
  syncing: boolean
}
export type Guide = ReturnType<import('./knowledge/index').Knowledge['read']>
export type OrganizationAction =
  | { type: 'refresh' | 'signIn' | 'cancel' | 'signOut' }
  | { type: 'switch' | 'accept' | 'revoke'; id: string }
  | { type: 'create'; name: string }
  | { type: 'assign'; accountId: string; department: string }
  | {
      type: 'connect'
      accountId: string
      grantId: string
      department: string
      sharing: { drafts: boolean; knowledge: boolean }
    }

export interface OrganizationView {
  canCreate?: boolean
  signedIn: boolean
  pendingCode?: string
  permissions?: { roles: string[]; desktop: boolean; directory: boolean; reports: boolean }
  email?: string
  selected?: string
  expires?: number
  organizations: {
    id: string
    name: string
    role: string
    colleagues?: string[]
    groups?: string[]
    grants: { id: string; host: string; departments: string[]; role: string }[]
  }[]
  invitations: { id: string; name: string; role: string }[]
  devices: { id: string; name: string; current: boolean; expires: number }[]
}

export interface Api {
  privacy(): Promise<{ locked: boolean; managed: boolean }>
  lock(): Promise<void>
  speechLanguages(): Promise<("en"|"sk")[]>
  accountPasskeys(): Promise<void>
  deviceDashboard():Promise<void>
  deviceApproval(account:string,department:string,request:boolean):Promise<{state:string,code?:string,until?:number}>
  exportDevice(): Promise<boolean>
  organization(action?: OrganizationAction): Promise<OrganizationView>
  findText(text: string, next?: boolean): Promise<string>
  wordAttachment(bytes: Uint8Array): Promise<string>
  assistance(input: unknown): Promise<string | undefined>
  onTeamWake(fn: () => void): () => void
  teamActivity(
    accountId: string,
    since: number,
  ): Promise<{ enabled: boolean; unread: number; ringing: boolean; live?: boolean }>
  teamChat(
    accountId: string,
    input: import('./team/chatTypes').ChatInput,
  ): Promise<import('./team/chatTypes').ChatState>
  guideRevision(
    accountId: string,
    samples: (import('./knowledge/samples').Sample & { searches?: KnowledgeQuery[] })[],
  ): Promise<string[]>
  diskUsage(accountId: string): Promise<import('./storage/size').AccountBytes>
  eraseLocal(): Promise<void>
  backtest(
    account: string,
    input: import('./knowledge/samples').Sample,
  ): Promise<import('./knowledge/samples').Outcome>
  shareVectors(account: string, enable: boolean): Promise<void>
  vectorCache(
    account: string,
    department: string,
    key: string,
    input?: import('./knowledge/vectors').Blocks,
  ): Promise<{ blocks?: import('./knowledge/vectors').Blocks; publish: boolean }>
  overlap(account: string, department: string): Promise<import('./knowledge/timeline').Report>
  moveStorage(account: string, mode: 'sql' | 'files'): Promise<'sql' | 'files'>
  supportPortal(): Promise<void>
  openTicket(account: string, id: string, version: number): Promise<void>
  conversation(account: string, id: string, version: number): Promise<Item>
  searchTickets(account: string, query: string): Promise<string[]>
  searchGuides(
    account: string,
    query: string,
    mode: import('./knowledge/search').SearchMode,
  ): Promise<import('./knowledge/search').GuideHit[]>
  archiveMap(
    account: string,
    mode: 'tag' | 'cluster',
    label?: string,
    offset?: number,
  ): Promise<{
    groups: { label: string; n: number }[]
    rows: {
      id: string
      created: string
      department: string
      subject: string
      preview: string
      n: number
      channel: string
    }[]
  }>
  askView(
    account: string,
    input: import('./agents/view').ViewRequest,
  ): ReturnType<typeof import('./agents/view').askView>
  askKnowledge(account: string, request: unknown): Promise<import('./agents/library').LibraryReply>
  website(
    account: string,
    request: unknown,
  ): ReturnType<import('./knowledge/website').Websites['request']>
  guideShelf(
    account: string,
    input: import('./knowledge/shelf').ShelfRequest,
  ): Promise<ReturnType<typeof import('./knowledge/shelf').shelf>>
  guides(account: string): Promise<{ id: string; path: string; edited: boolean }[]>
  guide(account: string, id: string): Promise<Guide>
  guideHistory(account: string, id: string): Promise<{ at: number; version: string; body: string }[]>
  saveGuide(account: string, id: string, version: string, body: string | null): Promise<Guide | null>
  reviseGuide(
    account: string,
    data: { document: string; discussion: string[]; request: string; file?: Attachment },
    expectedProvider?: Settings['provider'],
  ): Promise<{ answer: string; proposal?: string }>

  usage(): Promise<{
    plan: string
    windows: { label: string; usedPercent: number; resetsAt: number | null; minutes: number | null }[]
  }>
  poll(stamp: string): Promise<import('./core/feed').FeedUpdate | null>
  snapshot(): Promise<Snapshot>
  configure(s: Settings & { key?: string; mcpToken?: string }): Promise<void>
  sync(): Promise<void>
  runJob(account: string, task: import('./core/tasks').Job): Promise<string>
  schedule(account: string, task: import('./core/tasks').Job, minutes: number): Promise<void>
  plan(account: string, input: string, file?: Attachment): Promise<import('./agents/commands').Command>
  approveDraft(accountId: string, id: string, version: number): Promise<void>
  edit(id: string, version: number, body: string): Promise<void>
  undoRevisions(account: string, rows: { id: string; version: number }[]): Promise<number>
  reviseSelected(
    accountId: string,
    id: string,
    version: number,
    text: string,
    file?: Attachment,
  ): Promise<number>
  discuss(
    account: string,
    id: string,
    version: number,
    text: string,
    file?: Attachment,
  ): Promise<number | undefined>
  chat(id: string, version: number, text: string): Promise<void>
  ticketActions(
    account: string,
    id: string,
    version: number,
  ): Promise<import('./core/ticketActions').Options>
  manageTicket(
    account: string,
    id: string,
    version: number,
    op: import('./core/ticketActions').Operation,
    stamp?: string,
  ): Promise<void>
  sendReviewed(account: string, id: string, version: number, body: string): Promise<void>
  act(
    accountId: string,
    actions: { id: string; version: number; action: 'send' | 'resolve' }[],
  ): Promise<void>
  prepareOne(account: string, id: string, version: number): Promise<void>
  retry(id: string): Promise<void>
}
declare global {
  interface Window {
    inbox: Api
  }
}
export interface Account {
  sharedDir?: string
  knowledgeDir: string
  id: string
  label: string
  mode: InboxMode
  host: string
  department: string
}
export interface Project {
  workspaceId?: string
  id: string
  name: string
  knowledgeDir: string
  provider: 'demo' | Agent
  codexPath: string
  claudePath?: string
  kiroPath?: string
  geminiPath?: string
  opencodePath?: string
  accounts: Account[]
}
export type NewAccount = Omit<Account, 'id' | 'knowledgeDir'> & {
  key: string
  knowledgeDir?: string
  target?: number
  dailyDraftLimit?: number
}
export interface NewProject extends Omit<Project, 'id' | 'accounts' | 'workspaceId'> {
  id?: string
  accounts: NewAccount[]
}
export interface AgentInfo {
  name: string
  path: string
  supported: boolean
}
export interface Snapshot {
  workspaceId?: string
  personalProjects?: { id: string; name: string; accounts: number }[]
  projects: Project[]
  projectId: string
  accountId: string
  agents: AgentInfo[]
  gmailConfigured?: boolean
  privateGmail?: boolean
  outlookConfigured: boolean
  zendeskOAuth: boolean
}
export interface Api {
  providerChoices(account: string): Promise<Agent[]>
  switchProvider(account: string, provider: Agent): Promise<void>
  checkProvider(provider: Agent, path: string): Promise<void>
  authorizeOutlook(): Promise<{ email: string; handle: string }>
  authorizeGmail(): Promise<{ email: string; handle: string }>
  switchWorkspace(workspaceId: string | null): Promise<void>
  moveProjects(orgId: string, projectIds: string[]): Promise<void>
  switchAccount(projectId: string, accountId: string): Promise<void>
  saveProject(input: NewProject): Promise<void>
  testAccount(account: NewAccount): Promise<void>
  chooseFolder(): Promise<string>
}
export interface SkillInput {
  name: string
  description: string
  body: string
  audience: 'company' | 'department'
  department: string
}
export interface Snapshot {
  skills: { root: string; company: boolean; department: string; titles: string[] }
}
export interface Api {
  subscribeSkills(accountId: string, root: string, company: boolean, department: string): Promise<void>
  publishSkill(accountId: string, root: string, skill: SkillInput): Promise<string>
  authorizeZendesk(host: string): Promise<{ handle: string }>
  authorizeLiveAgent(host: string): Promise<string>
}
export interface Item {
  team?: {
    reviewRequired?: boolean
    canApprove?: boolean
    approvedBy?: string
    alternatives?: { body: string; author: string }[]
    version: number
    author: string
    updated: number
  }
}
export interface Snapshot {
  security?: ReturnType<import('./team/trust').Trust['status']>
  team: {
    checking?:boolean
    checkedAt?:number
    sharing?: { drafts: boolean; knowledge: boolean }
    vectors?: boolean
    github?: string
    peers?: string
    mode?: import('./team/trust').SyncMode
    url: string
    department: string
    error: string
  }
}
export interface Api {
  reconnectRepo(accountId: string, url: string, token: string): Promise<void>
  phoneStatus(): Promise<{
    appOnly?: boolean
    verifying?: boolean
    origin: string
    connected: boolean
    pending?: string
    direct: boolean
    relay?: string
    mode?: 'native' | 'relay'
    allowed: string[]
    grants: string[]
  } | null>
  phoneCode(): Promise<{ image: string; expires: number } | null>
  phonePair(
    account: string,
    selected: { id: string; version: number }[],
    mode?: 'native' | 'browser' | 'relay',
    permissions?: string[],
  ): Promise<string>
  phoneApprove(code: string): Promise<void>
  phoneRevoke(): Promise<void>
  repoStart(client: string): Promise<{ id: string; code: string }>
  repoPoll(id: string): Promise<boolean>
  installPolicy(pin: string, signed: string): Promise<void>
  knowledgeAccess(
    account: string,
    company: boolean,
  ): Promise<{
    role: 'reader' | 'publisher' | 'contributor'
    reviewers: { id: string; label: string }[]
  }>
  guidance(
    accountId: string,
    name: string,
    company: boolean,
    body?: string,
    action?: string,
    reviewer?: string,
  ): Promise<string>
  setTeam(
    accountId: string,
    url: string,
    department: string,
    token: string,
    options?: import('./team/trust').Options,
  ): Promise<void>
}
