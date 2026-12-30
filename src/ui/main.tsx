import { SidebarDivider } from './PanelDivider'
import {MergeReview} from './MergeReview'
import {syncStatus} from './SyncStatus'
import { PrivacyGate } from './PrivacyGate'
import { DesktopLock, OrganizationProvider } from './Organization'
import { ProjectPicker, type ProjectAction } from './ProjectPicker'
import { ViewChat, DialogAsk, type Context as ViewContext } from './ViewChat'
import { PrivateLibrary } from './PrivateLibrary'
import { Find } from './Find'
import { Voice, FileInput } from './PromptTools'
import type { Attachment } from '../agents/attachment'
import { useKnowledgeChat } from './useKnowledgeChat'
import type { GuideDrafts } from './GuideEditor'
import { AgentBar } from './AgentBar'
import { Library } from './Library'
import { Sidebar } from './Sidebar'
import { ActionBar, SupportInvitation, TicketActions } from './TicketActions'
import { type ActionName } from '../core/ticketActions'
import { DepartmentField } from './DepartmentField'
import { departmentName, findDepartment } from '../core/departments'
import { ticketLink } from '../core/ticketLink'
import { agentPaths, binaries } from './providers'
import { ConversationImport } from './ConversationImport'
import { CloudDocuments } from './CloudDocuments'
import { DraftAhead } from './DraftAhead'
import { mergeFeed } from '../core/feed'
import { rowHeight, useRows } from './useRows'
import { DraftQuality } from './DraftQuality'
import { type Selection } from './GuideFinder'
import { Bub, type Pose } from './Bub'
const TeamChat = React.lazy(() => import('./TeamChat').then((m) => ({ default: m.TeamChat })))
const Trends = React.lazy(() => import('./Trends').then((m) => ({ default: m.Trends })))
const Notebook = React.lazy(() => import('./Notebook').then((m) => ({ default: m.Notebook })))
import { Commands, Schedules } from './Commands'
import type { Command } from '../agents/commands'
import type { Job } from '../core/tasks'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ExternalLink,
  ChartColumn,
  ArrowUp,
  ArrowDownToLine,
  ArrowDownLeft,
  ArrowUpRight,
  LockKeyhole,
  FolderOpen,
  BookOpen,
  Check,
  CheckCheck,
  Clock,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Folder,
  Inbox,
  LoaderCircle,
  MessagesSquare,
  RefreshCw,
  Search,
  Send,
  Users,
  Sparkles,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { Item, Snapshot, Settings } from '../types'
import './style.css'
import {
  accountName,
  validScope,
  deskKey,
  isDesk,
  scopePlural,
  sourceNames,
  tenantOrigin,
  isMail,
  displayHost,
  hostLabel,
  scopeLabel,
  scopePlaceholder,
  scopeError,
  credentialError,
} from './desks'
import { DeskFields, SourceOptions } from './DeskFields'
import { DraftPrivacy } from './Team'
import { SharingHome } from './SharingHome'
import { agentName, providers } from './providers'
import { Usage } from './Usage'
import { Mobile, PhoneIndicator } from './Mobile'
import { Skills } from './Skills'
import { Wizard } from './Wizard'

const api = window.inbox
const queues: [string, LucideIcon, Item['status'][]][] = [
  ['Inbox', Inbox, ['ready', 'queued', 'preparing', 'review', 'failed', 'uncertain', 'sending']],
  ['Ready', Sparkles, ['ready', 'review']],
  ['Needs input', CircleAlert, ['review', 'failed', 'uncertain']],
  ['In progress', LoaderCircle, ['preparing', 'queued', 'sending']],
  ['Completed', CircleCheck, ['sent', 'resolved']],
]
const labels = {
  ready: 'Ready',
  review: 'Needs input',
  preparing: 'Preparing',
  queued: 'Queued',
  failed: 'Failed',
  uncertain: 'Verify manually',
  sending: 'Sending',
  sent: 'Sent',
  resolved: 'Resolved',
}
const canResolve = (t: Item) => ['ready', 'review'].includes(t.status)
const canEdit = (t: Item) => !!t.draft && ['ready', 'review'].includes(t.status)
const hour = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const stamp = (s?: string) => {
  if (!s || !Number.isFinite(Date.parse(s))) return ''
  const d = new Date(s)
  return d.toDateString() === new Date().toDateString() ? hour.format(d) : day.format(d)
}
function Avatar({ name }: { name: string }) {
  const initials = name
    .trim()
    .split(/[ @.]+/)
    .slice(0, 2)
    .map((s) => s[0])
    .join('')
    .toUpperCase()
  return (
    <span className={'avatar a' + (Array.from(name).reduce((a, c) => a + c.charCodeAt(0), 0) % 5)}>
      {initials || '?'}
    </span>
  )
}
function Modal({
  pose,
  title,
  close,
  children,
}: {
  pose: Pose
  title: string
  close: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      className={pose === 'mic' ? 'viewAssistant' : undefined}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <Bub pose={pose} />
        <h2>{title}</h2>
        <button className="icon" aria-label="Close" onClick={close}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  )
}
function LocalStorageChoice({ snapshot }: { snapshot: Snapshot }) {
  const [mode, change] = useState(snapshot.localStorageMode ?? 'sql')
  const [moving, lock] = useState(false)
  const [message, report] = useState('')
  const [folder, locate] = useState(snapshot.storageFolder)
  const target = mode === 'files' ? 'sql' : 'files'
  async function move() {
    lock(true)
    report('')
    try {
      change(await api.moveStorage(snapshot.accountId, target))
      locate((await api.snapshot()).storageFolder)
      report('Storage changed for this account.')
    } catch (error) {
      report(String(error))
    } finally {
      lock(false)
    }
  }
  return (
    <section className="storage-choice" aria-busy={moving}>
      <h4>Local storage</h4>
      <p>{mode === 'files' ? 'Encrypted local files' : 'Encrypted SQLite · Recommended'}</p>
      {mode === 'files' && (
        <p>
          Back up these files with the database.
          <br />
          <code style={{ overflowWrap: 'anywhere' }}>{folder}</code>
        </p>
      )}
      <p>Search indexes stay in SQLite. Moving records takes effect immediately.</p>
      <button type="button" disabled={moving} onClick={move}>
        {moving ? 'Please wait…' : target === 'files' ? 'Move to encrypted files' : 'Move to SQLite'}
      </button>
      <small role="status">{message}</small>
      <details>
        <summary>Delete local data</summary>
        <p>
          Remove all accounts and projects in this profile. Shared cloud data stays in place. Workspace
          owners can delete it separately under Plan &amp; billing in the cloud dashboard.
        </p>
        <button
          type="button"
          disabled={moving}
          onClick={() =>
            void api.eraseLocal().catch(() => report('Wait for active work to finish, then try again.'))
          }
        >
          Delete all local data…
        </button>
      </details>
    </section>
  )
}

const ticketText = new WeakMap<Item, string>()
function matchesTicket(t: Item, term: string) {
  if (!term) return true
  let text = ticketText.get(t)
  if (text === undefined) {
    text = [t.customer, t.subject, t.id, t.draft?.group, t.draft?.body, ...t.messages.map((m) => m.text)]
      .join(' ')
      .toLowerCase()
    ticketText.set(t, text)
  }
  return text.includes(term)
}
function Preferences({
  proposal,
  snapshot,
  save,
  close,
  busy,
  error,
}: {
  error: string
  proposal?: Pick<Settings, 'historyFrom' | 'historyTo'> | Pick<Settings, 'target'>
  snapshot: Snapshot
  save: (s: Settings & { key?: string; mcpToken?: string }) => void
  close: () => void
  busy: boolean
}) {
  const [s, set] = useState({
    ...snapshot.settings,
    ...proposal,
    ...(proposal && 'target' in proposal && proposal.target > 0 && snapshot.settings.autoDraft === false
      ? { autoDraft: true }
      : {}),
  })
  const [voice,setVoice]=useState(()=>localStorage.getItem('b3.voice')||'os')
  const [languages,available]=useState<('en'|'sk')[]>([])
  useEffect(()=>{void api.speechLanguages?.().then(available).catch(()=>{})},[])
  const [paths, setPaths] = useState(() => agentPaths(snapshot, s))
  const agent = agentName[s.provider]
  const [mcpToken, setMcpToken] = useState('')
  const [key, setKey] = useState('')
  const [identifier, setIdentifier] = useState('')
  const desk = isDesk(s.mode)
  const zendeskOAuth = s.mode === 'zendesk' && snapshot.zendeskOAuth
  const [connecting, setConnecting] = useState(false)
  const [connectionError, setConnectionError] = useState('')
  const credential = desk && !zendeskOAuth ? deskKey(s.mode, key, identifier) : key
  const invalidGroup = desk && !validScope(s.mode, s.department)
  const credentialMissing = desk && (!s.hasKey || !!key || !!identifier) && !credential
  const [folderError, setFolderError] = useState('')
  const account = snapshot.projects
    .find((p) => p.id === snapshot.projectId)
    ?.accounts.find((a) => a.id === snapshot.accountId)
  const normalize = (path: string) => path.trim().replace(/[/\\]+$/, '')
  const sharing = snapshot.projects.flatMap((project) =>
    project.accounts
      .filter(
        (a) =>
          a.id !== snapshot.accountId &&
          s.knowledgeDir &&
          [a.knowledgeDir, a.sharedDir].some(
            (dir) => normalize(dir || '') === normalize(s.knowledgeDir),
          ),
      )
      .map((a) => project.name + ' / ' + a.label),
  )
  const live = s.mode !== 'demo'
  const mail = isMail(s.mode)
  const types = s.guideTypes ?? ['md', 'txt']
  const today = new Date().toISOString().slice(0, 10)
  const resetsDrafts =
    s.indexPrimary !== snapshot.settings.indexPrimary ||
    s.historyMonths !== snapshot.settings.historyMonths ||
    s.historyFrom !== snapshot.settings.historyFrom ||
    s.historyTo !== snapshot.settings.historyTo ||
    JSON.stringify(s.guideTypes) !== JSON.stringify(snapshot.settings.guideTypes) ||
    !!s.learnHistory !== !!snapshot.settings.learnHistory ||
    s.sharedDir !== snapshot.settings.sharedDir ||
    !!key.trim() ||
    s.knowledgeDir.trim() !== snapshot.settings.knowledgeDir ||
    s.department.trim() !== snapshot.settings.department
  const field = (
    k: 'department' | 'knowledgeDir',
    title: string,
    placeholder = '',
    required = false,
  ) => (
    <label>
      {title}
      <input
        value={s[k]}
        placeholder={placeholder}
        required={required}
        onChange={(e) => set({ ...s, [k]: e.target.value, learnHistory: false })}
      />
    </label>
  )
  return (
    <Modal pose="gear" title={'Settings · ' + account?.label} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (busy || connecting || invalidGroup || credentialMissing) return
          if(voice==='os')localStorage.removeItem('b3.voice')
          else if(languages.some(l=>l===voice))localStorage.setItem('b3.voice',voice)
          save({
            ...s,
            ...(s.mode === 'liveagent' ? { mcpToken } : {}),
            ...(live && credential ? { key: credential } : {}),
            ...(live && s.provider !== 'demo'
              ? {
                  [s.provider + 'Path']: paths[s.provider].trim(),
                }
              : {}),
          })
        }}
      >
        <div className="scroll prefs" inert={busy}>
          {live && <DraftPrivacy state={snapshot} />}
          <h4>Ticket source</h4>
          <label>
            Connection
            <select value={s.mode} disabled>
              {!live && <option value="demo">Offline</option>}
              <SourceOptions />
            </select>
          </label>
          {live ? (
            <>
              <label>
                {hostLabel(s.mode)}
                <input value={displayHost(s.mode, s.host)} readOnly />
              </label>
              {desk && (
                <>
                  {s.mode !== 'helpscout' && (
                    <label>
                      {scopeLabel(s.mode)}
                      <input
                        value={s.department}
                        placeholder={scopePlaceholder(s.mode)}
                        required={s.mode === 'jira'}
                        aria-invalid={invalidGroup}
                        title={scopeError(s.mode)}
                        inputMode="numeric"
                        onChange={(e) => set({ ...s, department: e.target.value })}
                      />
                    </label>
                  )}
                  {invalidGroup && <p role="alert">{scopeError(s.mode)}</p>}
                </>
              )}
              {zendeskOAuth || mail ? (
                <>
                  {mail && (
                    <p>
                      Sign in with the same mailbox. Add a separate account to connect another address.
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={busy || connecting || (zendeskOAuth && !tenantOrigin(s.mode, s.host))}
                    onClick={async () => {
                      setConnecting(true)
                      setConnectionError('')
                      try {
                        if (mail) {
                          const result =
                            s.mode === 'gmail'
                              ? await api.authorizeGmail()
                              : await api.authorizeOutlook()
                          if (result.email.trim().toLowerCase() !== s.host.trim().toLowerCase())
                            throw Error(
                              'Choose the same mailbox or add a new account in Manage projects.',
                            )
                          setKey(result.handle)
                        } else {
                          const { handle } = await api.authorizeZendesk(s.host)
                          setKey(handle)
                        }
                        set((previous) => ({ ...previous, liveWrites: false }))
                      } catch (e) {
                        setConnectionError(
                          e instanceof Error
                            ? e.message.replace(/^Error invoking remote method .*?: Error: /, '')
                            : sourceNames[s.mode] + ' authorization failed.',
                        )
                      } finally {
                        setConnecting(false)
                      }
                    }}
                  >
                    {connecting
                      ? 'Waiting for ' + sourceNames[s.mode] + '…'
                      : key
                        ? 'Authorized · Save to connect'
                        : (s.hasKey ? 'Reconnect with ' : 'Connect with ') + sourceNames[s.mode]}
                  </button>
                  {connectionError && (
                    <p role="alert" className="error">
                      {connectionError}
                    </p>
                  )}
                </>
              ) : (
                desk && (
                  <>
                    <DeskFields
                      mode={s.mode}
                      identifier={identifier}
                      secret={key}
                      onIdentifier={(value) => {
                        setIdentifier(value)
                        set({ ...s, liveWrites: false })
                      }}
                      onSecret={(value) => {
                        setKey(value)
                        set({ ...s, liveWrites: false })
                      }}
                    />
                    <p>
                      {s.hasKey && 'Leave credentials blank to keep the saved connection. '}New
                      credentials are tested before saving.
                    </p>
                    {credentialMissing && <p role="alert">{credentialError(s.mode)}</p>}
                  </>
                )
              )}
              {s.mode === 'liveagent' && (
                <>
                  {snapshot.departmentNames && Object.keys(snapshot.departmentNames).length ? (
                    <label>
                      Department
                      <DepartmentField
                        names={snapshot.departmentNames}
                        value={s.department}
                        empty="All departments"
                        change={(department) => set({ ...s, department, learnHistory: false })}
                      />
                    </label>
                  ) : (
                    field('department', 'Department ID', 'Department identifier')
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      try {
                        setFolderError('')
                        const handle = await api.authorizeLiveAgent(s.host)
                        setKey(handle)
                        set({ ...s, liveWrites: false })
                      } catch (e) {
                        setFolderError(String(e))
                      }
                    }}
                  >
                    {key.startsWith('oauth:')
                      ? 'Authorized · Save to connect'
                      : s.oauth
                        ? 'Reconnect with LiveAgent'
                        : 'Connect with LiveAgent'}
                  </button>
                  <details>
                    <summary>Advanced · REST API and MCP token</summary>
                    <label>
                      API key
                      <input
                        autoComplete="off"
                        type="password"
                        placeholder={
                          s.hasKey && s.host === snapshot.settings.host
                            ? 'Saved · leave blank to keep'
                            : 'Enter your LiveAgent API key'
                        }
                        value={key.startsWith('oauth:') ? '' : key}
                        onChange={(e) => setKey(e.target.value)}
                      />
                    </label>
                    <label>
                      MCP endpoint for live actions
                      <input
                        value={s.mcpUrl || ''}
                        placeholder={s.host + '/…'}
                        onChange={(e) => {
                          setMcpToken('')
                          set({ ...s, mcpUrl: e.target.value, liveWrites: false })
                        }}
                      />
                    </label>
                    {s.mcpUrl && (
                      <label>
                        MCP bearer token
                        <input
                          type="password"
                          autoComplete="off"
                          placeholder={
                            snapshot.settings.mcpUrl === s.mcpUrl
                              ? 'Saved · leave blank to keep'
                              : 'Enter bearer token'
                          }
                          value={mcpToken}
                          onChange={(e) => setMcpToken(e.target.value)}
                        />
                      </label>
                    )}
                  </details>
                </>
              )}
              <label className="line">
                <input
                  type="checkbox"
                  checked={s.liveWrites}
                  onChange={(e) => set({ ...s, liveWrites: e.target.checked })}
                />
                {mail
                  ? 'Allow manual replies and mailbox actions in ' + sourceNames[s.mode]
                  : 'Allow manual replies and ticket actions in ' + sourceNames[s.mode]}
              </label>
              {desk && (
                <p>
                  Replies are visible to customers. Resolving without a reply may still trigger workflow
                  notifications.
                </p>
              )}
            </>
          ) : (
            <p>Demo actions stay on this device. Sync restores completed sample tickets.</p>
          )}
          <h4>Draft preparation</h4>
          <p>AI prepares replies. Only a person can send them.</p>
          <DraftAhead
            id="draft-target"
            daily={s.dailyDraftLimit}
            setDaily={live ? (dailyDraftLimit) => set({ ...s, dailyDraftLimit }) : undefined}
            value={s.autoDraft === false ? 0 : s.target}
            change={(target) =>
              set({ ...s, target, autoDraft: target > 0 && s.autoDraft === false ? true : s.autoDraft })
            }
          />
          <p>
            Existing drafts stay available. Running requests can finish. Failed drafts count until
            retried.
          </p>
          <div className="columns">
            <label>
              Agent
              <select
                disabled={!live}
                value={s.provider}
                onChange={(e) => set({ ...s, provider: e.target.value as Settings['provider'] })}
              >
                <option value="demo" disabled={live}>
                  {live ? 'Select an agent' : 'Demo assistant'}
                </option>
                {live &&
                  providers.map((id) => (
                    <option key={id} value={id}>
                      {agentName[id]}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {live && s.provider !== 'demo' && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={s.parallelDrafts === 1}
                  onChange={(e) => set({ ...s, parallelDrafts: e.target.checked ? 1 : 2 })}
                />
                Prepare one draft at a time to reduce CPU and memory use
              </label>
              <label>
                {agent + ' executable'}
                <input
                  required
                  spellCheck={false}
                  value={paths[s.provider]}
                  placeholder={binaries[s.provider]}
                  onChange={(e) => setPaths({ ...paths, [s.provider]: e.target.value })}
                />
              </label>
              <p>
                {agent} receives the conversation and can request knowledge searches through your
                configured account. Only use sources you are authorized to share. Changes to the agent or
                executable are checked before saving.
              </p>
            </>
          )}
          {(languages.length>0||voice!=='os')&&(
            <div className="dictationChoice">
              <strong>Dictation on this computer</strong>
              <div role="group" aria-label="Dictation on this computer">
                {(['os',...languages] as const).map(l=><button type="button" aria-pressed={voice===l} key={l} onClick={()=>setVoice(l)}>{l==='os'?'System':l==='en'?'English':'Slovak'}</button>)}
              </div>
              {voice!=='os'&&<small>{languages.some(l=>l===voice)?'TinyASR · Live transcription on this device':'Unavailable. Select System to restore dictation.'}</small>}
            </div>
          )}
          {snapshot.accountId && <LocalStorageChoice key={snapshot.accountId} snapshot={snapshot} />}
          {snapshot.accountId && live && (
            <>
              <label>
                Remove completed tickets from this computer
                <select
                  value={s.retentionMonths ?? 0}
                  onChange={(e) => set({ ...s, retentionMonths: Number(e.target.value) })}
                >
                  <option value={0}>Never</option>
                  {[1, 2, 3, 6, 9, 12, 18, 24, 36].map((n) => (
                    <option key={n} value={n}>
                      After {n} inactive {n === 1 ? 'month' : 'months'}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                Only sent and resolved tickets in this account. Cleanup runs after saving and daily while
                active. Helpdesk originals and audit records stay intact.
              </p>
            </>
          )}
          <h4 id="knowledge-sources">Local knowledge sources</h4>
          <p>Choose document types to index from the account and shared folders.</p>
          <div className="line">
            {(['md', 'txt'] as const).map((type) => (
              <label key={type} className="line">
                <input
                  type="checkbox"
                  checked={types.includes(type)}
                  onChange={(e) =>
                    set({
                      ...s,
                      guideTypes: e.target.checked ? [...types, type] : types.filter((t) => t !== type),
                    })
                  }
                />
                {type === 'md' ? 'Markdown (.md)' : 'Plain text (.txt)'}
              </label>
            ))}
          </div>
          {!types.length && (
            <p>No guide documents will be indexed. Archive statistics can still be calculated.</p>
          )}
          <label className="line">
            <input
              type="checkbox"
              checked={s.indexPrimary !== false}
              onChange={(e) => set({ ...s, indexPrimary: e.target.checked })}
            />
            Index guides from the account folder
          </label>
          {field('knowledgeDir', 'Knowledge folder', '/path/to/your/guides')}
          <div className="line">
            <button
              type="button"
              onClick={async () => {
                try {
                  setFolderError('')
                  const knowledgeDir = await api.chooseFolder()
                  if (knowledgeDir) set((v) => ({ ...v, knowledgeDir, learnHistory: false }))
                } catch (e) {
                  setFolderError(String(e))
                }
              }}
            >
              <FolderOpen />
              Choose folder
            </button>
            {s.knowledgeDir && (
              <button
                type="button"
                className="link"
                onClick={() => set({ ...s, knowledgeDir: '', learnHistory: false })}
              >
                Disconnect folder
              </button>
            )}
          </div>
          {folderError && <p className="error">{folderError}</p>}
          <p className="sharing">
            {s.knowledgeDir
              ? sharing.length
                ? 'Also configured for ' + sharing.join(', ')
                : 'No other account uses this folder path.'
              : 'No folder selected.'}{' '}
            {live &&
              'Matching folder content can be sent to ' +
                agent +
                ' with ticket messages. Only select documents this account can use.'}
          </p>
          <label>
            Additional shared guides
            <select
              value={s.sharedDir || ''}
              onChange={(e) => set({ ...s, sharedDir: e.target.value || undefined })}
            >
              <option value="">None</option>
              {[
                ...new Set([
                  s.sharedDir,
                  ...snapshot.projects.flatMap((p) => [
                    p.knowledgeDir,
                    ...p.accounts.map((a) => a.knowledgeDir),
                  ]),
                ]),
              ]
                .filter((d) => d && d !== s.knowledgeDir)
                .map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
            </select>
          </label>
          {s.sharedDir && (
            <p>
              Allow this account to use documents from {s.sharedDir}. Ticket histories and notes stay
              separate. Select None to revoke this access.
            </p>
          )}
          <p>{snapshot.indexed} currently indexed. Save to apply changes.</p>
          {s.mode === 'liveagent' && !s.department && (
            <>
              <h4>Historical learning</h4>
              <label className="line">
                <input
                  type="checkbox"
                  checked={!!s.learnHistory}
                  onChange={(e) => set({ ...s, learnHistory: e.target.checked })}
                />
                Use past replies to rank knowledge guides
              </label>
              <p>Use only the archive for {s.host}. This step keeps past messages out of AI prompts.</p>
              {s.learnHistory && (
                <div className="learningRange">
                  <div className="line">
                    <button type="button" aria-pressed={!s.historyFrom&&!s.historyTo}
                      onClick={()=>set({...s,historyFrom:undefined,historyTo:undefined})}>Rolling period</button>
                    <button type="button" aria-pressed={!!(s.historyFrom||s.historyTo)&&s.historyFrom!=='0001-01-01'}
                      onClick={()=>set({...s,historyMonths:s.historyMonths||undefined,historyFrom:s.historyFrom==='0001-01-01'?undefined:s.historyFrom,historyTo:s.historyTo||today})}>Custom dates</button>
                    <button type="button" aria-pressed={s.historyFrom==='0001-01-01'}
                      onClick={()=>set({...s,historyMonths:s.historyMonths||undefined,historyFrom:'0001-01-01',historyTo:undefined})}>All history</button>
                  </div>
                  {!s.historyFrom&&!s.historyTo ? <label className="line">Last
                    <input type="number" aria-label="Months of ticket history" required min={1} max={1200} step={1} value={s.historyMonths===0?'':s.historyMonths??24}
                    onChange={e=>set({...s,historyMonths:Number(e.target.value)})}/>
                    {s.historyMonths===1?'month':'months'}
                  </label> : s.historyFrom!=='0001-01-01' && <div className="line">
                    <label>From<input type="date" max={s.historyTo||today} value={s.historyFrom||''}
                      onChange={e=>set({...s,historyFrom:e.target.value||undefined})}/></label>
                    <label>Through<input type="date" min={s.historyFrom} max={today} value={s.historyTo||''}
                      onChange={e=>set({...s,historyTo:e.target.value||undefined})}/></label>
                  </div>}
                  <p>Based on when tickets were created (UTC).</p>
                </div>
              )}
            </>
          )}
        </div>
        {resetsDrafts && (
          <div className="notice">
            Saving replaces drafts, edits and chat history for open tickets in this account.
          </div>
        )}
        {error && (
          <div role="alert" className="notice error">
            {error}
          </div>
        )}
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={
              busy ||
              connecting ||
              invalidGroup ||
              credentialMissing ||
              (live && (s.provider === 'demo' || !paths[s.provider].trim()))
            }
          >
            {resetsDrafts ? 'Save & reset drafts' : 'Save settings'}
          </button>
        </footer>
      </form>
    </Modal>
  )
}
type Change = { version: number; body: string; base:string; revision:string }
type Approval = { accountId: string; tickets: Item[]; action: 'send' | 'resolve'; host: string }
function IndexProgress({ history: h }: { history: Snapshot['history'] }) {
  const progress = h.progress
  if (h.error) return null
  if (!progress)
    return h.running ? (
      <progress aria-label="Counting archived tickets" style={{ width: '100%' }} />
    ) : null
  const { found, processed, cases, replies } = progress
  return (
    <div role="status" aria-live="polite">
      <progress
        aria-label="Tickets processed"
        style={{ width: '100%', accentColor: '#117769' }}
        max={found || 1}
        value={!h.running && !found ? 1 : processed}
      />
      <p>
        {found.toLocaleString()} found · {processed.toLocaleString()} processed ·{' '}
        {(processed - cases).toLocaleString()} skipped
      </p>
      <strong>
        {cases.toLocaleString()} eligible tickets indexed · {replies.toLocaleString()} human replies
      </strong>
      <p>
        {found ? 'Only topic and citation counts are stored.' : 'No tickets found in this date range.'}
      </p>
    </div>
  )
}
function App() {
  const [state, setState] = useState<Snapshot>()
  const [setupSync, setSetupSync] = useState(false)
  const [setup, setSetup] = useState<{ workspace?: string; action: ProjectAction }>()
  const wizard = setup?.workspace === state?.workspaceId ? setup?.action : undefined
  const manage = (action?: ProjectAction) =>
    setSetup(action ? { workspace: state?.workspaceId, action } : undefined)
  const [pollError, pollWarn] = useState('')
  const feed = useRef<{ stamp: string; snapshot: Snapshot } | undefined>(undefined)
  const seq = useRef(0)
  const refresh = async () => {
    const n = ++seq.current
    const next = await api.poll(feed.current?.stamp ?? '')
    if (n === seq.current) {
      if (next) {
        feed.current = mergeFeed(feed.current, next)
        setState(feed.current.snapshot)
      }
      pollWarn('')
    }
  }
  useEffect(() => {
    const poll = () => refresh().catch((e) => pollWarn(String(e)))
    poll()
    const timer = setInterval(poll, 2300)
    return () => clearInterval(timer)
  }, [])
  if (!state)
    return (
      <main className="empty">
        <Bub pose="coffee" />
        Opening workspace…{pollError}
      </main>
    )
  return (
    <OrganizationProvider state={state} refresh={refresh}>
      <Find key={JSON.stringify([state.workspaceId, state.accountId])} />
      {state.projects.length > 0 && (
        <InboxView
          key={JSON.stringify([state.workspaceId, state.projectId, state.accountId])}
          state={state}
          refresh={refresh}
          manage={manage}
          setupSync={setupSync}
          clearSetup={() => setSetupSync(false)}
        />
      )}
      {(wizard || !state.projects.length) && (
        <Wizard
          create={wizard === 'add'}
          state={state}
          close={(setup) => {
            manage(undefined)
            setSetupSync(setup === true)
          }}
          refresh={refresh}
        />
      )}
      {pollError && <div className="toast error">{pollError}</div>}
    </OrganizationProvider>
  )
}
function InboxView({
  state,
  refresh,
  manage,
  setupSync,
  clearSetup,
}: {
  setupSync: boolean
  clearSetup: () => void
  state: Snapshot
  refresh: () => Promise<void>
  manage: (action: ProjectAction) => void
}) {
  const [queue, setQueue] = useState(0)
  const [dept, setDept] = useState('')
  const [query, search] = useState('')
  const [focus, show] = useState('')
  const [batch, setBatch] = useState<{
    rows: Item[]
    file?: Attachment
    instruction: string
    done: number
    stopping?: boolean
  }>()
  const [undo, setUndo] = useState<{ id: string; version: number }[]>([])
  const stopBatch = useRef(false)
  const [picked, setPicked] = useState<Record<string, number>>({})
  const [mapOnly, filterMap] = useState(false)
  const pick: typeof setPicked = (value) => {
    if (typeof value !== 'function' && !Object.keys(value).length) filterMap(false)
    setPicked(value)
  }
  const [edits, edit] = useState<Record<string, Change>>({})
  const [asking, setAsking] = useState<{ id: string }>()
  const followChat = useRef<{ id: string; count: number } | undefined>(undefined)
  const [files, attach] = useState<Record<string, Attachment>>({})
  const [prompts, prompt] = useState<Record<string, string>>({})
  const [usageOpen, showUsage] = useState(false)
  const [phoneOpen, showPhone] = useState(false)
  const [teamOpen, showTeam] = useState(false)
  useEffect(() => {
    if (setupSync) {
      showTeam(true)
      clearSetup()
    }
  }, [setupSync])
  const [skillsOpen, showSkills] = useState(false)
  const [busy, working] = useState(false)
  const guideDrafts = useRef<GuideDrafts>(new Map()).current
  const knowledgeChat = useKnowledgeChat(state)
  const [page, changePage] = useState<'inbox' | 'chat' | 'knowledge' | 'private' | 'trends' | 'backtest'>('inbox')
  const [onCall, setOnCall] = useState(false)
  const setPage = (next: typeof page) => {
    if (page === 'chat' && next !== 'chat' && onCall && !window.confirm('Leave the call and stop sharing?')) return
    if(next !== 'chat') setOnCall(false)
    changePage(next)
  }
  const learning = page === 'knowledge' || page === 'private'
  const privateKey = JSON.stringify([
    state.accountId,
    state.settings.mode,
    state.settings.host,
    state.settings.department,
    state.security?.device.id,
    state.security?.epoch,
    state.security?.locked,
  ])
  const privateDrafts = React.useMemo<GuideDrafts>(() => new Map(), [privateKey])
  const inInbox = page === 'inbox'
  const backToInbox = () => setPage('inbox')
  const [selection, chooseGuide] = useState<Selection>()
  const [topic, seed] = useState('')
  const [editing, openEditor] = useState(false)
  const [startSources, setStartSources] = useState(false)
  const [guideQuery, setGuideQuery] = useState('')
  function setLearning(open: boolean, query = '') {
    setGuideQuery(query)
    setPage(open ? 'knowledge' : 'inbox')
  }
  const [commands, control] = useState<ViewContext | false>(false)
  const [tasks, schedule] = useState(false)
  useEffect(() => {
    if (!learning || (!busy && !state.history.running)) return
    const timer = setInterval(() => void refresh().catch(() => {}), 350)
    return () => clearInterval(timer)
  }, [learning, busy, state.history.running])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        const dialog = [...document.querySelectorAll('dialog[open]')].at(-1)
        if (dialog) {
          dialog.querySelector<HTMLButtonElement>('[aria-label="Ask AI about this view"]')?.click()
          return
        }
        document
          .querySelector<HTMLButtonElement>(
            '.workspacePage [data-ask-view],.list:not([hidden]) [data-ask-view]',
          )
          ?.click()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const [proposal, suggest] = useState<
    Pick<Settings, 'historyFrom' | 'historyTo'> | Pick<Settings, 'target'>
  >()
  const [prefs, settings] = useState(false)
  const [room, openRoom] = useState<{ account: string; ticket?: { id: string; subject: string } }>()
  const [activity, badge] = useState<{ unread: number; ringing: boolean }>()
  useEffect(() => {
    badge(undefined)
    if (page === 'chat' || (!state.team.url && !state.workspaceId)) return
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined
    const since = Date.now()
    let polling=false, pending=false
    const poll = async () => {
      if(stopped)return
      if(polling){pending=true;return}
      pending=false
      clearTimeout(timer)
      polling=true
      let live=false
      try {
        const result = await api.teamActivity(state.accountId, since)
        if (stopped || !result.enabled) return
        live=!!result.live
        badge(result)
      } catch {
        if (stopped) return
        badge(undefined)
      }finally{polling=false}
      if (!stopped) timer = setTimeout(poll, pending ? 50 : live ? 25000 : document.hidden ? 15000 : 5000)
    }
    const unsubscribe=api.onTeamWake(poll)
    void poll()
    return () => {
      unsubscribe()
      stopped = true
      clearTimeout(timer)
    }
  }, [page === 'chat', state.workspaceId, state.accountId, state.team.url, state.team.department, state.security?.epoch])
  const [management, setManagement] = useState<{ account: string; t: Item; initial?: ActionName }>()
  const [approval, approve] = useState<Approval>()
  const [error, warn] = useState('')
  const [toast, notify] = useState('')
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => notify(''), 3500)
      return () => clearTimeout(t)
    }
  }, [toast])
  async function run(task: () => Promise<void>) {
    if (busy) return
    working(true)
    warn('')
    notify('')
    try {
      await task()
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e))
    } finally {
      await refresh().catch((e) => warn(String(e)))
      working(false)
    }
  }
  const alert =
    error || toast ? (
      <div role="alert" className={'toast ' + (error ? 'error' : '')}>
        {error || toast}
        <button
          className="icon"
          aria-label="Dismiss"
          onClick={() => {
            warn('')
            notify('')
          }}
        >
          <X />
        </button>
      </div>
    ) : null
  const { items, settings: s } = state
  const project = state.projects.find((p) => p.id === state.projectId)
  const account = project?.accounts.find((a) => a.id === state.accountId)
  const demo = s.mode === 'demo'
  const mail = isMail(s.mode)
  const destination = sourceNames[s.mode]
  const scope = scopePlural(s.mode)
  const allScopes = 'All ' + scope
  const resolveLabel = mail ? 'Archive' : 'Resolve'
  const statusLabel = (t: Item) =>
    t.status === 'resolved' && t.outcome && t.outcome.kind !== 'resolve'
      ? ((
          {
            answered: 'Answered',
            postpone: 'Postponed',
            spam: 'Spam',
            delete: 'Deleted',
            restore: 'Closed',
            junk: 'Junk',
            pending: 'Pending',
            hold: 'On hold',
            close: 'Closed',
          } as Record<string, string>
        )[t.outcome.kind] ?? 'Updated')
      : canEdit(t) && t.team?.reviewRequired
        ? t.team.approvedBy
          ? 'Approved'
          : t.team.canApprove
            ? 'Needs review'
            : 'Pending approval'
        : mail && t.status === 'resolved'
          ? 'Archived'
          : labels[t.status]
  const write = demo || s.liveWrites
  const deptName = (id: string) => departmentName(state.departmentNames, id)
  const scoped = React.useMemo(() => items.filter((t) => !dept || t.department === dept), [items, dept])
  const term = query.trim().toLowerCase()
  const indexed = items.length > 200 && term.length > 0
  const [results, found] = useState<{ term: string; items: Item[]; ids: Set<string> | null }>()
  useEffect(() => {
    if (!indexed) {
      found(undefined)
      return
    }
    let active = true
    const timer = setTimeout(() => {
      void api
        .searchTickets(state.accountId, term)
        .then((ids) => {
          if (active) found({ term, items, ids: new Set(ids) })
        })
        .catch(() => {
          if (active) found({ term, items, ids: null })
        })
    }, 90)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [term, items, indexed, state.accountId])
  const searching = indexed && (results?.term !== term || results.items !== items)
  const [preparation, followReply] = useState<{
    id: string
    queue: number
    query: string
    dept: string
    version: number
  }>()
  const following =
    preparation &&
    focus === preparation.id &&
    preparation.queue === queue &&
    preparation.query === query &&
    preparation.dept === dept &&
    inInbox
      ? preparation
      : undefined
  function prepareReply(row: Item) {
    if (busy || state.syncing) return
    show(row.id)
    followReply({ id: row.id, queue, query, dept, version: row.version })
    void run(async () => {
      try {
        await api.prepareOne(state.accountId, row.id, row.version)
      } catch (e) {
        followReply(undefined)
        throw e
      }
    })
  }
  const shown = React.useMemo(() => {
    if (searching) return []
    return scoped.filter(
      (t) =>
        (!mapOnly || Object.hasOwn(picked, t.id)) &&
        (queues[queue][2].includes(t.status) ||
          (following?.id === t.id && ['preparing', 'failed', 'review', 'ready'].includes(t.status))) &&
        ((indexed ? results?.ids?.has(t.id) : matchesTicket(t, term)) ||
          (!!term && deptName(t.department).toLowerCase().includes(term))),
    )
  }, [
    scoped,
    queue,
    following,
    term,
    mapOnly,
    picked,
    indexed,
    results,
    searching,
    state.departmentNames,
  ])
  const current = shown.find((t) => t.id === focus) || shown[0]
  const [detail, loaded] = useState<{ row: Item; full?: Item }>()
  const [retryRead, requestRead] = useState(0)
  useEffect(() => {
    if (!current?.previewOnly && !current?.summaryOnly) {
      loaded(undefined)
      return
    }
    let active = true
    const read = () =>
      void api
        .conversation(state.accountId, current.id, current.version)
        .then((full) => {
          if (active) loaded({ row: current, full })
        })
        .catch(() => {
          if (active) loaded({ row: current })
        })
    const timer = setTimeout(read, current.summaryOnly ? 180 : 0)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [state.accountId, current, retryRead])
  const ticket = current?.summaryOnly
    ? detail?.row === current && detail.full
      ? detail.full
      : current
    : current?.previewOnly
      ? detail?.row === current
        ? detail.full
        : undefined
      : current
  const conversationPane = useRef<HTMLDivElement>(null)
  // Position once on entry, including asynchronously hydrated conversations.
  // Draft edits, new evidence and polling must not pull the reader back down.
  React.useLayoutEffect(() => {
    const pane = conversationPane.current
    if (!pane || !ticket || ticket.summaryOnly) return
    const latest = pane.querySelector<HTMLElement>('[data-latest]')
    if (!latest) return
    const top = latest.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop
    pane.scrollTop = latest.offsetHeight + top > pane.clientHeight - 80 ? Math.max(0, top - 12) : 0
  }, [state.accountId, ticket?.id, ticket?.summaryOnly, ticket?.messages.length])
  // Follow only an explicit preparation. Polling, prefetch and background drafts
  // must never scroll a conversation the reviewer is already reading.
  React.useLayoutEffect(() => {
    if (!preparation) return
    if (!following) {
      followReply(undefined)
      return
    }
    if (searching) return
    if (!current || current.id !== following.id) {
      followReply(undefined)
      return
    }
    if (!ticket || ticket.version === following.version || ticket.status === 'preparing') return
    const pane = conversationPane.current
    const failed = ticket.status === 'failed'
    const target = pane?.querySelector<HTMLElement>(failed ? '[data-draft-error]' : '.suggestedReply')
    if (pane && target) {
      pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12
      if (!queues[queue][2].includes(ticket.status)) setQueue(failed ? 2 : 1)
    } else if (!ticket.draft)
      warn('The ticket changed while preparing the reply. Review it and try again.')
    followReply(undefined)
  }, [preparation, following, current, ticket, queue, searching])
  const jumpButton = useRef<HTMLButtonElement>(null)
  React.useLayoutEffect(() => {
    const pane = conversationPane.current
    const button = jumpButton.current
    if (!pane || !button) return
    const update = () => {
      button.hidden = pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2
    }
    const observer = new ResizeObserver(update)
    observer.observe(pane)
    if (pane.firstElementChild) observer.observe(pane.firstElementChild)
    pane.addEventListener('scroll', update)
    update()
    return () => {
      pane.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [state.accountId, ticket?.id, ticket?.summaryOnly, ticket?.messages.length])
  React.useLayoutEffect(() => {
    const next = followChat.current
    if (!next || !ticket) return
    if (next.id !== ticket.id) {
      followChat.current = undefined
      return
    }
    if (ticket.chat.length > next.count && conversationPane.current) {
      followChat.current = undefined
      const change = ticket.chat.at(-1)?.draftChange
      const pane = conversationPane.current
      const target = pane.querySelector<HTMLElement>('.suggestedReply')
      if (target && (change === 'updated' || change === 'review'))
        pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12
      else pane.scrollTop = pane.scrollHeight
    }
  }, [ticket?.id, ticket?.chat.length])
  function jumpToEnd() {
    const pane = conversationPane.current
    if (pane) {
      pane.focus({ preventScroll: true })
      pane.scrollTop = pane.scrollHeight
      if (jumpButton.current) jumpButton.current.hidden = true
    }
  }
  const pos = shown.indexOf(current)
  const searchField = useRef<HTMLInputElement>(null)
  const rows = useRows(shown.length, pos, current?.id)
  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      if (!inInbox) return
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.isComposing ||
        document.querySelector('dialog[open]')
      )
        return
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('input,textarea,select,[contenteditable]')
      )
        return
      if (event.key === '/') {
        event.preventDefault()
        searchField.current?.focus()
      }
      if (event.key === 'j' && shown[pos + 1]) show(shown[pos + 1].id)
      if (event.key === 'k' && shown[pos - 1]) show(shown[pos - 1].id)
    }
    window.addEventListener('keydown', navigate)
    return () => window.removeEventListener('keydown', navigate)
  }, [pos, shown, inInbox])
  const selected = React.useMemo(
    () => (Object.keys(picked).length ? shown.filter((t) => Object.hasOwn(picked, t.id)) : []),
    [shown, picked],
  )
  const counts = React.useMemo(() => {
    const buckets = new Map<string, number>()
    for (const t of scoped) buckets.set(t.status, (buckets.get(t.status) || 0) + 1)
    return queues.map((q) => q[2].reduce((n, s) => n + (buckets.get(s) || 0), 0))
  }, [scoped])
  const departments = React.useMemo(
    () => [
      '',
      ...[...new Set(items.map((t) => t.department).filter(Boolean))].sort((a, b) =>
        deptName(a).localeCompare(deptName(b)),
      ),
    ],
    [items, state.departmentNames],
  )
  const restorable = React.useMemo(() => {
    if (!undo.length) return false
    const versions = new Map(undo.map((row) => [row.id, row.version]))
    for (const item of items)
      if (!item.team && versions.get(item.id) === item.version) versions.delete(item.id)
    return versions.size === 0
  }, [items, undo])
  const changed =
    Object.keys(picked).length !== selected.length || selected.some((t) => picked[t.id] !== t.version)
  const group = ticket?.draft?.group
  const similar = React.useMemo(
    () => (group ? shown.filter((t) => t.draft?.group === group && canEdit(t)) : []),
    [shown, group],
  )
  const choose = (list: Item[]) => pick(Object.fromEntries(list.map((t) => [t.id, t.version])))
  const dirty = (t: Item) => edits[t.id] && edits[t.id].body !== t.draft?.body
  const protectWorkspace = () =>
    (!onCall || window.confirm('Leave the call and stop sharing?')) && protectEdits()
  const protectEdits = () =>
    (!privateDrafts.size && !guideDrafts.size && !items.some(dirty)) ||
    window.confirm('Continue with unsaved edits? Switching accounts will discard them.')
  const clearEdit = (id: string) =>
    edit((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  const reset = () => {
    show('')
    pick({})
    search('')
  }
  const targets = selected.length ? selected : ticket ? [ticket] : []
  const canBatch =
    selected.length > 0 &&
    selected.length <= 100 &&
    !changed &&
    !busy &&
    !state.syncing &&
    selected.every((t) => canEdit(t) && !dirty(t) && !t.team?.alternatives?.length)
  function startBatch(instruction = '') {
    if (canBatch) setBatch({ rows: selected, instruction, done: 0 })
  }
  function stop() {
    if (!busy) return setBatch(undefined)
    stopBatch.current = true
    setBatch((prev) => prev && { ...prev, stopping: true })
  }
  function reviseBatch() {
    if (!batch || !batch.instruction.trim() || busy) return
    const { rows, instruction } = batch
    setUndo([])
    const revised: { id: string; version: number }[] = []
    stopBatch.current = false
    void run(async () => {
      let done = 0
      try {
        for (const row of rows) {
          if (stopBatch.current) break
          const version = await api.reviseSelected(
            state.accountId,
            row.id,
            row.version,
            instruction.trim(),
            batch.file,
          )
          if (!shareDrafts && !row.team) revised.push({ id: row.id, version })
          pick((prev) => ({ ...prev, [row.id]: version }))
          done++
          setBatch((prev) => prev && { ...prev, done })
        }
        notify(done + ' of ' + rows.length + ' revised. Review before sending.')
      } catch (e) {
        throw Error(
          done + ' of ' + rows.length + ' revised. Stopped at ' + rows[done].subject + '. ' + String(e),
        )
      } finally {
        setUndo(revised)
        setBatch(undefined)
      }
    })
  }
  const shareDrafts = !!state.team.url && state.team.sharing?.drafts !== false
  const meshBlocked =
    state.team.mode === 'mesh' && targets.some((t) => t.department === state.team.department)
  const pendingReview = targets.some((t) => t.team?.reviewRequired && !t.team.approvedBy)
  const promptKey = ticket ? JSON.stringify([ticket.id, ticket.revision]) : ''
  const agentPrompt = prompts[promptKey] ?? ''
  const pending = asking?.id === ticket?.id ? asking : undefined
  const actionsBlocked =
    pendingReview ||
    meshBlocked ||
    targets.length > 100 ||
    busy ||
    !!pending ||
    state.syncing ||
    !write ||
    changed
  const blocked = actionsBlocked || targets.some((t) => dirty(t))
  const direct = ticket && canEdit(ticket) && !selected.length && !demo
  const displayed = ticket ? (edits[ticket.id]?.body ?? ticket.draft?.body ?? '') : ''

  const review = (action: Approval['action']) =>
    approve({ accountId: state.accountId, action, tickets: targets, host: demo ? 'Demo' : s.host })
  const stale =
    approval &&
    (approval.accountId !== state.accountId ||
      approval.host !== (demo ? 'Demo' : s.host) ||
      approval.tickets.some(
        (t) =>
          !items.some(
            (n) =>
              t.id === n.id &&
              t.version === n.version &&
              t.revision === n.revision &&
              t.source === n.source,
          ),
      ))
  function applyCommand({ action: a, value: v }: Command) {
    control(false)
    const reject = () => warn('Check the current selection, account permissions and unsaved edits.')
    if (busy) return reject()
    const q = queues.findIndex((row) => row[0].toLowerCase() === a)
    if (q >= 0) {
      backToInbox()
      reset()
      setQueue(q)
      return
    }
    switch (a) {
      case 'range':
      case 'target': {
        if (a === 'range' && !s.learnHistory)
          return warn('Enable the verified LiveAgent archive manually before selecting dates.')
        const [historyFrom, historyTo] = v.split(' ')
        suggest(a === 'range' ? { historyFrom, historyTo } : { target: Number(v) })
        settings(true)
        requestAnimationFrame(() =>
          document
            .getElementById(a === 'range' ? 'knowledge-sources' : 'draft-target')
            ?.scrollIntoView(),
        )
        return
      }
      case 'tasks':
        return schedule(true)
      case 'trends':
      case 'backtest':
        return setPage(a)
      case 'editor':
        return openEditor(true)
      case 'knowledge':
        return setLearning(true, v)
      case 'skills':
        return showSkills(true)
      case 'usage':
        return showUsage(true)
      case 'clear':
        reset()
        setDept('')
        return
      case 'search':
        backToInbox()
        reset()
        search(v)
        return
      case 'department': {
        const d = findDepartment(departments, state.departmentNames, v)
        if (!d) return reject()
        reset()
        setDept(d)
        return
      }
      case 'account': {
        const matches = state.projects.flatMap((p) =>
          p.accounts.filter((x) => x.label.toLowerCase() === v.toLowerCase()).map((x) => [p.id, x.id]),
        )
        const first = matches[0]
        if (matches.length !== 1) return warn('Enter a unique account label or switch manually.')
        if (protectEdits()) void run(() => api.switchAccount(first[0], first[1]))
        return
      }
      case 'next':
      case 'previous': {
        const t = shown[pos + (a === 'next' ? 1 : -1)]
        if (t) {
          pick({})
          show(t.id)
        } else reject()
        return
      }
      case 'select all':
        return choose(shown.filter(canEdit))
      case 'similar':
        return choose(similar)
      case 'schedule':
      case 'pause': {
        const [job, n] = v.split(' ')
        return void run(async () => {
          await api.schedule(state.accountId, job as Job, a === 'pause' ? 0 : Number(n))
          schedule(true)
        })
      }
      case 'index':
      case 'sync':
      case 'draft':
        if (a === 'index') setLearning(true)
        return void run(async () => notify(await api.runJob(state.accountId, a)))
      case 'retry':
        if (ticket?.status === 'failed') return prepareReply(ticket)
        return reject()
      case 'revise':
        if (canBatch) return startBatch(v)
        if (ticket && !selected.length && canEdit(ticket) && !dirty(ticket))
          return void run(() => api.chat(ticket.id, ticket.version, v))
        return reject()
    }
  }
  return (
    <div className="shell">
      <aside>
        <div className="brand">
          <Bub
            pose={
              query
                ? 'search'
                : selected.length
                  ? 'letters'
                  : (['envelope', 'yes', 'puzzled', 'run', 'celebrate'] as const)[queue]
            }
          />
          b3.inbox
          <DesktopLock />
        </div>
        <ProjectPicker
          state={state}
          disabled={busy}
          guard={protectWorkspace}
          security={() => showTeam(true)}
          switchAccount={async (project, account) => {
            if (!protectWorkspace()) return
            await api.switchAccount(project, account)
            await refresh()
          }}
          select={(projectId, accountId) => {
            if (protectWorkspace()) void run(() => api.switchAccount(projectId, accountId))
          }}
          manage={(action) => {
            if (protectWorkspace()) manage(action)
          }}
        />
        <Sidebar
          groups={{
            queues: {
              label: 'Queues',
              summary: queues[queue][0] + ' · ' + counts[queue],
              content: (
                <>
                  {queues.map(([label, Icon], i) => (
                    <button
                      key={label}
                      className={'nav ' + (inInbox && queue === i ? 'on' : '')}
                      title={
                        i === 1 ? 'Prepared replies, including those that need your input' : undefined
                      }
                      onClick={() => {
                        backToInbox()
                        if (!inInbox && queue === i) return
                        setQueue(i)
                        reset()
                      }}
                    >
                      <Icon />
                      {label}
                      <small>{counts[i]}</small>
                    </button>
                  ))}
                </>
              ),
            },
            departments: {
              label: scope[0].toUpperCase() + scope.slice(1),
              summary: deptName(dept) || allScopes,
              content: (
                <div className="departments">
                  {departments.map((d) => (
                    <button
                      className={'nav ' + (dept === d ? 'on' : '')}
                      key={d}
                      onClick={() => {
                        if (!inInbox) backToInbox()
                        setDept(d)
                        reset()
                      }}
                    >
                      <Folder />
                      <span className="truncate">{deptName(d) || allScopes}</span>
                    </button>
                  ))}
                </div>
              ),
            },
            knowledge: {
              label: 'Knowledge',
              standalone: true,
              content: (
                <button
                  className={learning ? 'nav on' : 'nav'}
                  aria-current={learning ? 'page' : undefined}
                  disabled={busy}
                  onClick={() => setLearning(true)}
                >
                  <BookOpen />
                  Knowledge
                  <small>
                    {state.history.cases ? state.history.cases.toLocaleString() : state.indexed}
                  </small>
                </button>
              ),
            },
            insights: {
              label: 'Insights',
              standalone: true,
              content: (
                <button
                  className={page === 'trends' || page === 'backtest' ? 'nav on' : 'nav'}
                  aria-current={page === 'trends' || page === 'backtest' ? 'page' : undefined}
                  onClick={() => setPage('trends')}
                >
                  <ChartColumn />
                  Insights
                </button>
              ),
            },
            team: {
              label: 'Team',
              summary: activity?.ringing
                ? 'Incoming call'
                : activity?.unread
                  ? activity.unread + ' unread'
                  : undefined,
              content: (
                <>
                  {' '}
                  <button className={page === 'chat' ? 'nav on' : 'nav'} aria-current={page === 'chat' ? 'page' : undefined} onClick={() => { if(page !== 'chat'){ openRoom({ account: state.accountId });setPage('chat') } }}>
                    <MessagesSquare />
                    Team chat
                    {activity?.ringing ? (
                      <small className="pill ready">Incoming call</small>
                    ) : activity?.unread ? (
                      <small className="pill ready">{activity.unread}</small>
                    ) : null}
                  </button>
                  <PhoneIndicator open={() => showPhone(true)} />
                  <button className="nav" disabled={busy} onClick={() => showTeam(true)}>
                    <Users />
                    {state.workspaceId ? (state.team.url?'Project sharing':'Share with team') : 'Security & sync'}
                    {(!state.workspaceId||state.team.url)&&<small className="truncate" title={syncStatus(state)}>{state.team.checkedAt&&!state.team.error&&!state.team.checking?'Checked':syncStatus(state)}</small>}
                  </button>
                </>
              ),
            },
          }}
        />
        <AgentBar
          key={state.accountId}
          state={state}
          busy={busy}
          usage={() => showUsage(true)}
          settings={() => settings(true)}
          change={async (provider) => {
            await api.switchProvider(state.accountId, provider)
            await refresh()
            notify(agentName[provider] + ' selected. Existing drafts kept.')
          }}
        />
      </aside>
      <SidebarDivider />
      <section hidden={!inInbox} className="list">
        <header>
          <h2>{queue === 1 ? 'Ready for review' : queues[queue][0]}</h2>
          <span className="count">{shown.length}</span>
          <button
            className="icon"
            title="Ask AI · Ctrl/⌘ K"
            aria-label="Ask AI"
            data-ask-view
            onClick={() => control({ view: queues[queue][0], rows: shown, selected })}
          >
            <Sparkles />
          </button>
          <button
            className="icon"
            title="Scheduled tasks"
            aria-label="Scheduled tasks"
            onClick={() => schedule(true)}
          >
            <Clock />
          </button>
          <button
            aria-label="Sync tickets"
            title={demo ? 'Restore sample tickets' : 'Sync tickets'}
            className="icon right"
            disabled={busy || state.syncing}
            onClick={() => run(() => api.sync())}
          >
            <RefreshCw className={state.syncing ? 'spin' : ''} />
          </button>
        </header>
        <div className="search">
          <Search />
          <input
            ref={searchField}
            placeholder="Search tickets, messages and drafts…"
            aria-label="Search tickets"
            aria-keyshortcuts="/"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              pick({})
            }}
          />
          {!query && <kbd>/</kbd>}
          {query && (
            <button
              className="icon"
              aria-label="Clear search"
              onClick={() => {
                search('')
                pick({})
              }}
            >
              <X />
            </button>
          )}
        </div>
        {!!undo.length && !shareDrafts && restorable && undo.every((u) => !edits[u.id]) && (
          <button
            type="button"
            className="link"
            disabled={busy || state.syncing}
            onClick={() =>
              void run(async () => {
                const count = await api.undoRevisions(state.accountId, undo)
                setUndo([])
                pick({})
                notify(count === 1 ? 'Local draft restored.' : count + ' local drafts restored.')
              })
            }
          >
            Undo last revision · {undo.length} local {undo.length === 1 ? 'draft' : 'drafts'}
          </button>
        )}
        <div className="bulk">
          {selected.length || mapOnly ? (
            <>
              <b>{selected.length} selected</b>
              <button className="link" disabled={!canBatch} onClick={() => startBatch()}>
                Revise with AI
              </button>
              <button className="link right" onClick={() => pick({})}>
                Clear selection
              </button>
            </>
          ) : (
            <>
              <span className="truncate">{deptName(dept) || allScopes}</span>
              {similar.length > 1 && (
                <button className="link right" onClick={() => choose(similar)} title={group}>
                  Select {similar.length} similar
                </button>
              )}
            </>
          )}
        </div>
        <div className="scroll rows" ref={rows.ref} aria-busy={searching}>
          {rows.start > 0 && <div aria-hidden style={{ height: rows.above }} />}
          {shown.slice(rows.start, rows.end).map((t) => (
            <div
              key={t.id}
              style={rows.virtual ? { height: rowHeight } : undefined}
              className={
                'row ' +
                (t === current ? 'current ' : '') +
                (Object.hasOwn(picked, t.id) ? 'picked' : '')
              }
            >
              {canResolve(t) && (
                <input
                  aria-label={'Select ' + t.subject}
                  type="checkbox"
                  checked={Object.hasOwn(picked, t.id)}
                  onChange={(e) =>
                    e.target.checked
                      ? pick({ ...picked, [t.id]: t.version })
                      : choose(selected.filter((x) => x !== t))
                  }
                />
              )}
              <button onClick={() => show(t.id)}>
                <div className="line">
                  <Avatar name={t.customer} />
                  <b className="truncate">{t.customer}</b>
                  <time>{stamp(t.updatedAt)}</time>
                </div>
                <strong className="truncate">{t.subject}</strong>
                <span className="truncate snippet">
                  {t.messages.at(-1)?.text || (t.summaryOnly ? deptName(t.department) : '')}
                </span>
                <div className="line">
                  <span className={'pill ' + t.status}>{dirty(t) ? 'Edited' : statusLabel(t)}</span>
                  <span className="truncate">
                    {shareDrafts && t.team
                      ? 'Shared · ' + t.team.author
                      : t.draft?.group || (t.summaryOnly ? '' : deptName(t.department))}
                  </span>
                </div>
              </button>
            </div>
          ))}
          {rows.end < shown.length && <div aria-hidden style={{ height: rows.below }} />}
          {!shown.length && (
            <div className="empty">
              <Inbox />
              {searching ? 'Searching tickets…' : 'No matching tickets'}
            </div>
          )}
        </div>
      </section>
      <main hidden={!inInbox}>
        {meshBlocked && (
          <div className="notice">
            Direct peers share edits. Connect S3 or a coordinator for shared sending and resolution.
          </div>
        )}
        {state.team.error && <div className="notice error">Team sync · {state.team.error}</div>}
        {state.notice && (
          <div className={state.notice.startsWith('Sync failed') ? 'notice error' : 'syncStatus'}>
            {state.notice}
          </div>
        )}
        {ticket ? (
          <>
            <header className="ticketNav">
              <span className="truncate">{deptName(ticket.department) || account?.label}</span>
              <ChevronRight />
              {ticketLink(s, ticket) ? (
                <button
                  className="link ticketLink"
                  title={'Open in ' + sourceNames[ticket.source] + ' in your default browser'}
                  aria-label={'Open ticket ' + ticket.id + ' in ' + sourceNames[ticket.source]}
                  onClick={() =>
                    void api
                      .openTicket(state.accountId, ticket.id, ticket.version)
                      .catch((e) => warn(e.message))
                  }
                >
                  <code className="truncate">{ticket.id}</code>
                  <ExternalLink size={13} aria-hidden="true" />
                </button>
              ) : (
                <code className="truncate">{ticket.id}</code>
              )}
              {state.team.url && state.team.department === ticket.department && (
                <button
                  className="icon"
                  aria-label="Discuss with team"
                  title="Discuss with team"
                  onClick={() => {
                    setPage('chat')
                    openRoom({
                      account: state.accountId,
                      ticket: { id: ticket.id, subject: ticket.subject },
                    })}
                  }
                >
                  <MessagesSquare />
                </button>
              )}
              <ActionBar
                ticket={ticket}
                usage={state.actionUsage}
                disabled={
                  busy ||
                  state.syncing ||
                  !!dirty(ticket) ||
                  !!selected.length ||
                  pendingReview ||
                  meshBlocked
                }
                open={(initial) => setManagement({ account: state.accountId, t: ticket, initial })}
              />
              <span className="right">
                {pos + 1} of {shown.length}
              </span>
              <button
                className="icon"
                disabled={!pos}
                aria-label="Previous ticket"
                title="Previous ticket (K)"
                aria-keyshortcuts="k"
                onClick={() => show(shown[pos - 1].id)}
              >
                <ChevronLeft />
              </button>
              <button
                className="icon"
                disabled={pos === shown.length - 1}
                aria-label="Next ticket"
                title="Next ticket (J)"
                aria-keyshortcuts="j"
                onClick={() => show(shown[pos + 1].id)}
              >
                <ChevronRight />
              </button>
            </header>
            <div className="conversationFrame">
              <div
                ref={conversationPane}
                role="region"
                aria-label="Ticket conversation"
                tabIndex={0}
                className="scroll content ticketConversation"
                key={ticket.id}
              >
                <div className="conversationBody">
                  <h1>{ticket.subject}</h1>
                  {ticket.summaryOnly && (
                    <p role="status">
                      {detail?.row === current ? (
                        <>
                          Conversation unavailable.{' '}
                          <button
                            className="link"
                            onClick={() => {
                              loaded(undefined)
                              requestRead((n) => n + 1)
                            }}
                          >
                            Retry loading
                          </button>
                        </>
                      ) : (
                        'Loading conversation from LiveAgent…'
                      )}
                    </p>
                  )}
                  {ticket.messages.map((m, i) => (
                    <article
                      key={i}
                      className={
                        'ticketMessage ' +
                        (m.role === 'note'
                          ? 'internal'
                          : m.role === 'customer'
                            ? 'incoming'
                            : 'outgoing')
                      }
                      data-latest={i === ticket.messages.length - 1 || undefined}
                    >
                      <div className="line">
                        {m.role === 'customer' ? (
                          <ArrowDownLeft aria-hidden />
                        ) : m.role === 'note' ? (
                          <LockKeyhole aria-hidden />
                        ) : (
                          <ArrowUpRight aria-hidden />
                        )}
                        <b>
                          {m.role === 'customer'
                            ? 'Customer'
                            : m.role === 'note'
                              ? 'Internal note'
                              : 'Helpdesk'}
                        </b>
                        {m.role === 'customer' && ticket.customer && (
                          <span className="truncate" title={ticket.customer}>
                            {ticket.customer}
                          </span>
                        )}
                        <time>{stamp(m.at)}</time>
                      </div>
                      <p>{m.text}</p>
                    </article>
                  ))}
                  {ticket.error && (
                    <p data-draft-error role="alert" className="notice error">
                      {ticket.error}
                    </p>
                  )}
                  {ticket.status === 'failed' && !following && (
                    <button disabled={busy || state.syncing} onClick={() => prepareReply(ticket)}>
                      Retry draft
                    </button>
                  )}
                  {ticket.status === 'uncertain' && (
                    <p>
                      Check this conversation in {destination} before taking further action to avoid a
                      duplicate.
                    </p>
                  )}
                  {ticket.status === 'queued' && !ticket.summaryOnly && !following && (
                    <div className="line">
                      <button disabled={busy || state.syncing} onClick={() => prepareReply(ticket)}>
                        <Sparkles /> Prepare reply
                      </button>
                      <small>
                        {!s.target || s.autoDraft === false
                          ? 'On demand'
                          : s.dailyDraftLimit && (state.autoDraftsToday ?? 0) >= s.dailyDraftLimit
                            ? 'Daily limit reached'
                            : 'Queued'}{' '}
                        · Manual requests use AI separately
                      </small>
                    </div>
                  )}
                  {(following || ['preparing', 'sending'].includes(ticket.status)) && (
                    <p role="status" className="line" data-preparing>
                      <LoaderCircle className="spin" />
                      {following ? agentName[s.provider] + ' is preparing a reply' : statusLabel(ticket)}
                      …
                    </p>
                  )}
                  {ticket.draft && (
                    <div
                      className={'draft ' + (ticket.status === 'sent' ? 'sentReply' : 'suggestedReply')}
                    >
                      <div className="line">
                        {ticket.status === 'sent' ? <CheckCheck /> : <Bub pose="envelope" />}
                        <b>{ticket.status === 'sent' ? 'Sent reply' : 'Suggested reply'}</b>
                        {canEdit(ticket) && <Voice field="reply" disabled={busy || !!pending} />}
                        <span className={'pill right ' + ticket.status}>{statusLabel(ticket)}</span>
                      </div>
                      {shareDrafts && ticket.team && canEdit(ticket) && (
                        <p className="line">
                          <Users /> Shared · {ticket.team.author} ·{' '}
                          {new Date(ticket.team.updated).toLocaleString()}
                        </p>
                      )}
                      {ticket.team?.reviewRequired && canEdit(ticket) && (
                        <section className="protection">
                          <strong>
                            {dirty(ticket)
                              ? 'Unsaved changes require a new review'
                              : ticket.team.approvedBy
                                ? 'Approved by ' + ticket.team.approvedBy
                                : 'Waiting for second-person approval'}
                          </strong>
                          <p>
                            {dirty(ticket)
                              ? 'Save your edits for review or discard them to restore the shared version.'
                              : ticket.team.approvedBy
                                ? 'Editing this reply will clear the approval.'
                                : ticket.team.canApprove
                                  ? 'Review the conversation and the reply below. Approval does not send the reply.'
                                  : 'Another authorized reviewer must approve this version before it can be sent or closed.'}
                          </p>
                          {ticket.team.canApprove && !ticket.team.approvedBy && (
                            <button
                              disabled={busy || state.syncing || !!dirty(ticket)}
                              onClick={() =>
                                run(async () => {
                                  await api.approveDraft(state.accountId, ticket.id, ticket.version)
                                  pick({})
                                  notify('Draft approved. No reply sent.')
                                })
                              }
                            >
                              <CheckCheck /> Approve this version
                            </button>
                          )}
                        </section>
                      )}
                      {ticket.team?.alternatives?.length && canEdit(ticket) ? (
                        <section className="protection">
                          <strong>Peers edited this reply independently</strong>
                          <p>Compare the versions. Saving your selection replaces the other versions.</p>
                          {[ticket.draft, ...ticket.team.alternatives].map((v, i) => (
                            <details key={i}>
                              <summary>{i === 0 ? 'Current version' : 'Alternative ' + i}</summary>
                              <p style={{ whiteSpace: 'pre-wrap' }}>{v.body}</p>
                              <button
                                disabled={busy || !!dirty(ticket)}
                                onClick={() =>
                                  run(async () => {
                                    await api.edit(ticket.id, ticket.version, v.body)
                                    pick({})
                                  })
                                }
                              >
                                Keep this version
                              </button>
                            </details>
                          ))}
                        </section>
                      ) : null}
                      <textarea
                        data-voice="reply" data-voice-context={ticket.id}
                        aria-label="Reply draft"
                        rows={6}
                        readOnly={!canEdit(ticket) || busy || !!pending}
                        value={edits[ticket.id]?.body ?? ticket.draft.body}
                        onChange={(e) =>
                          edit({
                            ...edits,
                            [ticket.id]: {
                              body: e.target.value,
                              base: edits[ticket.id]?.base ?? ticket.draft!.body,
                              revision: edits[ticket.id]?.revision ?? ticket.revision,
                              version: edits[ticket.id]?.version ?? ticket.version,
                            },
                          })
                        }
                      />
                      {dirty(ticket) && ticket.team && !ticket.team.alternatives?.length && edits[ticket.id].revision===ticket.revision && edits[ticket.id].version!==ticket.version && canEdit(ticket) && (
                        <MergeReview key={JSON.stringify([state.accountId,ticket.id,ticket.version,state.settings.provider])} account={state.accountId} provider={state.settings.provider} base={edits[ticket.id].base} local={edits[ticket.id].body} remote={ticket.draft.body} disabled={busy} reply
                          accept={body=>{if(body===ticket.draft!.body)clearEdit(ticket.id);else edit(prev=>({...prev,[ticket.id]:{body,version:ticket.version,base:ticket.draft!.body,revision:ticket.revision}}))}}/>
                      )}
                      {dirty(ticket) && (
                        <div className="line save">
                          {edits[ticket.id].version !== ticket.version
                            ? 'Ticket changed. Copy edits before discarding.'
                            : 'Unsaved edits'}
                          <button className="link right" onClick={() => clearEdit(ticket.id)}>
                            Discard
                          </button>
                          <button
                            disabled={
                              busy ||
                              !canEdit(ticket) ||
                              edits[ticket.id].version !== ticket.version ||
                              !edits[ticket.id].body.trim()
                            }
                            onClick={() =>
                              run(async () => {
                                await api.edit(ticket.id, ticket.version, edits[ticket.id].body)
                                clearEdit(ticket.id)
                                pick({})
                              })
                            }
                          >
                            Save edits
                          </button>
                        </div>
                      )}
                      <DraftQuality
                        key={JSON.stringify([state.accountId, ticket.id, ticket.revision])}
                        accountId={state.accountId}
                        ticket={ticket}
                        body={edits[ticket.id]?.body ?? ticket.draft.body}
                      />
                      <details open={ticket.status === 'review'}>
                        <summary>Guidance & sources · {ticket.evidence.length}</summary>
                        <p>{ticket.draft.reason}</p>
                        {ticket.searches?.length ? (
                          <details>
                            <summary>Agent searches · {ticket.searches.length}</summary>
                            {ticket.searches.map(({ query, mode, added }, i) => (
                              <p key={i}>
                                {mode} · “{query}” · {added} new passages
                              </p>
                            ))}
                          </details>
                        ) : (
                          ticket.searches && <p>No knowledge search requested.</p>
                        )}
                        {ticket.evidence.map((e, i) => (
                          <details key={i}>
                            <summary>{e.title}</summary>
                            <code>{e.path}</code>
                            <p>{e.text}</p>
                          </details>
                        ))}
                      </details>
                    </div>
                  )}
                  {(ticket.chat.length > 0 || pending) && (
                    <div className="chat ticketDiscussion" role="log" aria-label="Private AI discussion">
                      {ticket.chat.map((m, i) => (
                        <p key={i} className={m.role === 'user' ? 'question' : 'response'}>
                          <b>
                            {m.role === 'user'
                              ? 'You'
                              : m.provider
                                ? agentName[m.provider]
                                : 'Assistant'}
                            {m.draftChange &&
                              (m.draftChange === 'unchanged'
                                ? ' · Draft unchanged'
                                : m.draftChange === 'review'
                                  ? ' · Draft updated for review'
                                  : ' · Draft updated')}
                          </b>
                          {m.text}
                        </p>
                      ))}
                      {pending && (
                        <p role="status">
                          <LoaderCircle className="spin" /> Thinking…
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                ref={jumpButton}
                hidden
                className="icon jumpEnd"
                onClick={jumpToEnd}
                aria-label="Jump to end of ticket"
                title="Jump to end of ticket"
              >
                <ArrowDownToLine />
              </button>
            </div>
            {!ticket.summaryOnly &&
              !selected.length &&
              !['preparing', 'sending'].includes(ticket.status) && (
                <form
                  className="composer"
                  aria-label="Private ticket assistant"
                  key={ticket.id}
                  onSubmit={async (e) => {
                    e.preventDefault()
                    const text = agentPrompt.trim()
                    if (!text || busy || asking || dirty(ticket)) return
                    warn('')
                    setAsking({ id: ticket.id })
                    followChat.current = { id: ticket.id, count: ticket.chat.length }
                    try {
                      const revised = await api.discuss(
                        state.accountId,
                        ticket.id,
                        ticket.version,
                        text,
                        files[promptKey],
                      )
                      if (revised !== undefined) {
                        clearEdit(ticket.id)
                        if (!shareDrafts && !ticket.team)
                          setUndo([{ id: ticket.id, version: revised }])
                        notify('Draft updated. Review before sending.')
                      }
                      attach((f) => ({ ...f, [promptKey]: undefined }))
                      prompt((p) => ({ ...p, [promptKey]: '' }))
                      await refresh()
                    } catch (error) {
                      followChat.current = undefined
                      warn(error instanceof Error ? error.message : String(error))
                    } finally {
                      setAsking(undefined)
                    }
                  }}
                >
                  <textarea
                    rows={1}
                    maxLength={8000}
                    data-voice="ticket question" data-voice-context={ticket.id}
                    aria-label="Ask about this ticket or request a draft edit"
                    title="Enter sends to AI · Shift+Enter adds a line"
                    value={agentPrompt}
                    disabled={busy || !!dirty(ticket)}
                    readOnly={!!pending}
                    placeholder={
                      dirty(ticket)
                        ? 'Save edits before asking the assistant'
                        : canEdit(ticket) && !ticket.team?.alternatives?.length
                          ? 'Ask ' + agentName[s.provider] + ' a question or request a draft edit…'
                          : 'Ask ' + agentName[s.provider] + ' about this ticket…'
                    }
                    onKeyDown={(e) => {
                      if (
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        e.nativeEvent.keyCode !== 229
                      ) {
                        e.preventDefault()
                        if (!e.repeat) e.currentTarget.form?.requestSubmit()
                      }
                    }}
                    onChange={(e) => {
                      const value = e.currentTarget.value
                      prompt((p) => ({ ...p, [promptKey]: value }))
                    }}
                  />
                  <FileInput
                    key={promptKey}
                    value={files[promptKey]}
                    change={(file) => attach((f) => ({ ...f, [promptKey]: file }))}
                    disabled={busy || !!asking || !!dirty(ticket)}
                  />
                  <Voice field="ticket question" disabled={busy || !!asking || !!dirty(ticket)} />
                  <button
                    className="primary icon"
                    type="submit"
                    title="Send to AI · Enter"
                    aria-label="Send to ticket assistant"
                    disabled={busy || !!asking || !agentPrompt.trim() || !!dirty(ticket)}
                  >
                    {pending ? <LoaderCircle className="spin" /> : <ArrowUp />}
                  </button>
                </form>
              )}
            {(selected.length > 0 || canResolve(ticket)) && (
              <footer>
                <small>
                  {targets.length > 100
                    ? 'Select up to 100 tickets.'
                    : pendingReview
                      ? 'Second-person approval required'
                      : changed
                        ? 'Selection changed. Reselect tickets.'
                        : !write
                          ? 'Read only'
                          : selected.length
                            ? selected.length + ' selected'
                            : demo
                              ? 'Demo · no emails sent'
                              : destination}
                </small>
                <button
                  disabled={blocked || !targets.every(canResolve)}
                  onClick={() => review('resolve')}
                >
                  <CheckCheck />
                  {resolveLabel}
                  {isDesk(s.mode) ? ' without reply' : ' silently'}
                </button>
                <button
                  className="primary"
                  type="button"
                  data-send-ticket={direct ? ticket.id : undefined}
                  data-account={state.accountId}
                  data-version={ticket.version}
                  disabled={
                    direct
                      ? actionsBlocked ||
                        !displayed.trim() ||
                        !!ticket.team?.alternatives?.length ||
                        !!(
                          dirty(ticket) &&
                          (edits[ticket.id].version !== ticket.version || ticket.team?.reviewRequired)
                        )
                      : blocked || !targets.every((t) => canEdit(t) && t.draft?.body.trim())
                  }
                  onClick={() =>
                    direct
                      ? run(async () => {
                          await api.sendReviewed(state.accountId, ticket.id, ticket.version, displayed)
                          clearEdit(ticket.id)
                          notify('Reply sent.')
                          const next = shown[pos + 1] ?? shown[pos - 1]
                          if (next) show(next.id)
                        })
                      : review('send')
                  }
                >
                  <Send />
                  {direct ? 'Send' : 'Review & send'}
                  {selected.length ? ' (' + selected.length + ')' : ''}
                </button>
              </footer>
            )}
          </>
        ) : current?.previewOnly || searching || (indexed && results?.ids === null) ? (
          <div className="empty" role="status">
            {searching
              ? 'Searching tickets…'
              : indexed && results?.ids === null
                ? 'Search unavailable. Try again.'
                : detail?.row === current
                  ? 'Conversation unavailable. Refresh to try again.'
                  : 'Loading conversation…'}
          </div>
        ) : (
          <div className="empty">
            <CircleCheck />
            <h2>
              {s.learnHistory && !s.hasKey
                ? (account?.label || s.host) + ' · historical archive'
                : s.oauth && state.notice.includes('daily limit')
                  ? (account?.label || s.host) + ' · sync paused'
                  : 'Nothing to review'}
            </h2>
            {s.learnHistory && (
              <>
                <span>
                  {state.history.running
                    ? 'Learning from the archive…'
                    : state.history.error ||
                      state.history.cases.toLocaleString() +
                        ' eligible tickets · ' +
                        state.indexed +
                        ' documents'}
                </span>
                <button onClick={() => setLearning(true)}>View historical learning</button>
              </>
            )}
            {s.learnHistory && !s.hasKey && (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const key = await api.authorizeLiveAgent(s.host)
                    await api.configure({ ...s, key, liveWrites: false })
                  })
                }
              >
                {busy ? 'Waiting for LiveAgent…' : 'Connect with LiveAgent'}
              </button>
            )}
            <button disabled={busy} onClick={() => settings(true)}>
              Account settings
            </button>
          </div>
        )}
      </main>
      {batch && (
        <Modal pose="type" title={'Revise ' + batch.rows.length + ' drafts'} close={stop}>
          <div className="scroll prefs">
            <p>
              One instruction for all selected drafts. Each conversation is processed separately by{' '}
              {agentName[s.provider]}. No replies will be sent.
            </p>
            <textarea
              data-voice="group instruction"
              aria-label="Group instruction"
              maxLength={8000}
              disabled={busy}
              value={batch.instruction}
              placeholder={demo ? 'Try “shorter” or “warmer”' : 'What should change in each reply?'}
              onChange={(e) => setBatch({ ...batch, instruction: e.target.value })}
            />
            <div className="promptExtras">
              <Voice field="group instruction" disabled={busy} />
              <FileInput
                disabled={busy}
                value={batch.file}
                change={(file) => setBatch({ ...batch, file })}
              />
            </div>
            {busy && (
              <div role="status">
                <progress value={batch.done} max={batch.rows.length} /> {batch.done} of{' '}
                {batch.rows.length} revised
              </div>
            )}
            {batch.rows.map((row, i) => (
              <p key={row.id}>
                {i < batch.done ? '✓ ' : ''}
                {row.customer} · {row.subject}
              </p>
            ))}
          </div>
          <footer>
            {busy ? (
              <button disabled={batch.stopping} onClick={stop}>
                {batch.stopping ? 'Stopping…' : 'Stop after current draft'}
              </button>
            ) : (
              <button
                className="primary"
                disabled={
                  !batch.instruction.trim() ||
                  !canBatch ||
                  batch.rows.some((t) => picked[t.id] !== t.version)
                }
                onClick={reviseBatch}
              >
                Revise drafts
              </button>
            )}
          </footer>
        </Modal>
      )}
      {usageOpen && (
        <Modal pose="watch" title={'Usage · ' + account?.label} close={() => showUsage(false)}>
          <Usage
            state={state}
            openSettings={() => {
              showUsage(false)
              settings(true)
            }}
          />
        </Modal>
      )}
      {phoneOpen && (
        <Modal pose="phone" title="Connect phone" close={() => showPhone(false)}>
          <div className="scroll prefs">
            <Mobile key={state.accountId} state={state} standalone />
          </div>
        </Modal>
      )}
      {teamOpen && (
        <Modal pose="shield" title={state.workspaceId ? (state.team.url?'Project sharing':'Share with team') : 'Security & sync'} close={() => showTeam(false)}>
          <SharingHome preferred={dept} guard={protectWorkspace}
            key={JSON.stringify([state.workspaceId,state.accountId,state.team.url])}
            state={state}
            refresh={refresh}
            close={() => showTeam(false)}
          />
        </Modal>
      )}
      {skillsOpen && <Skills state={state} close={() => showSkills(false)} refresh={refresh} />}
      <DialogAsk ask={control} />
      {commands && (
        <Modal pose="mic" title={'Ask AI · ' + commands.view} close={() => control(false)}>
          <div className="scroll prefs">
            <ViewChat key={s.provider} state={state} context={commands}>
              <Commands
                askKnowledge={(text, file) => {
                  control(false)
                  setLearning(true)
                  void knowledgeChat.send(text, undefined, file)
                }}
                asking={!!knowledgeChat.request && !knowledgeChat.request.error}
                state={state}
                selection={JSON.stringify([ticket?.id, targets.map((t) => [t.id, t.version])])}
                apply={applyCommand}
              />
            </ViewChat>
          </div>
        </Modal>
      )}
      {tasks && (
        <Modal pose="clock" title={'Scheduled tasks · ' + account?.label} close={() => schedule(false)}>
          <div className="scroll prefs">
            <Schedules state={state} refresh={refresh} />
          </div>
        </Modal>
      )}
      {(page === 'trends' || page === 'backtest') && (
        <React.Suspense fallback={<LoaderCircle className="spin" />}>
          <Trends
            configure={() => settings(true)}
            sources={() => {
              setStartSources(true)
              setLearning(true)
            }}
            askView={control}
            key={JSON.stringify([state.accountId, dept, page])}
            state={state}
            department={dept}
            initial={page}
            select={(rows) => {
              if (
                rows.some(
                  (row) =>
                    !scoped.some(
                      (t) =>
                        t.id === row.id &&
                        t.version === row.version &&
                        t.revision === row.revision &&
                        canEdit(t),
                    ),
                )
              ) {
                backToInbox()
                warn('A mapped draft changed. Reopen the map to select current drafts.')
                return
              }
              backToInbox()
              search('')
              setQueue(0)
              choose(rows)
              filterMap(true)
              show(rows[0].id)
            }}
            write={(title) => {
              seed(title)
              backToInbox()
              openEditor(true)
            }}
            open={(t) => {
              if (!items.some((x) => x.id === t.id)) return warn('Ticket is no longer available.')
              backToInbox()
              reset()
              setQueue(queues[4][2].includes(items.find((x) => x.id === t.id)!.status) ? 4 : 0)
              show(t.id)
            }}
          />
        </React.Suspense>
      )}
      {editing && (
        <React.Suspense
          fallback={
            <Modal pose="coffee" title="Opening editor…" close={() => openEditor(false)}>
              <LoaderCircle className="spin" />
            </Modal>
          }
        >
          <Notebook
            initial={selection}
            topic={topic}
            key={state.accountId}
            state={state}
            close={() => {
              chooseGuide(undefined)
              seed('')
              openEditor(false)
              void refresh()
            }}
          />
        </React.Suspense>
      )}
      {page === 'private' && (
        <PrivateLibrary
          openCompany={() => setPage('knowledge')}
          provider={s.provider}
          key={privateKey}
          account={state.accountId}
          drafts={privateDrafts}
        />
      )}
      {page === 'knowledge' && (
        <Library
          initialSources={startSources}
          sourcesOpened={() => setStartSources(false)}
          openPrivate={() => setPage('private')}
          key={JSON.stringify([state.accountId, s.host, s.department, s.provider, guideQuery])}
          state={state}
          query={guideQuery}
          edit={(choice) => {
            chooseGuide(choice)
            openEditor(true)
          }}
          editing={editing}
          refresh={refresh}
          drafts={guideDrafts}
          discussion={knowledgeChat}
        >
          <div className="line">
            <button onClick={() => showSkills(true)}>
              Shared skills · {state.skills.titles.length}
            </button>
          </div>
          <h4>Account sources</h4>
          {!demo && <CloudDocuments key={state.accountId} account={state.accountId} refresh={refresh} />}
          <ConversationImport key={state.accountId} state={state} />
          <p>
            {(s.guideTypes ?? ['md', 'txt'])
              .map((t) => (t === 'md' ? 'Markdown' : 'Plain text'))
              .join(' · ') || 'Documents disabled'}
          </p>
          <p>
            {state.indexed} indexed documents ·{' '}
            {s.indexPrimary === false ? 'Account guides disabled · ' : ''}{' '}
            {s.knowledgeDir || 'No folder selected'}
          </p>
          {s.sharedDir && <p>Shared · {s.sharedDir}</p>}
          {s.learnHistory && (
            <>
              <h4>Historical learning</h4>
              <p>
                {state.history.running
                  ? 'Reading archive…'
                  : state.history.error ||
                    (state.history.updated
                      ? 'Updated ' + new Date(state.history.updated).toLocaleString()
                      : 'Waiting for sync')}
              </p>
              <p>
                {s.historyFrom === '0001-01-01' || (!s.historyFrom && s.historyTo)
                  ? 'First available'
                  : s.historyFrom || ('Last '+(s.historyMonths??24)+(s.historyMonths===1?' month':' months'))}{' '}
                · through {s.historyTo || 'today'} (UTC)
              </p>
              <IndexProgress history={state.history} />
              {!state.history.running && (
                <>
                  <details>
                    <summary>How ranking works · {state.history.matched} matches</summary>
                    <p>
                      Articles cited in at least two tickets can rank higher. Your current policy takes
                      priority.
                    </p>
                    {state.history.top.map((x) => (
                      <p key={x.topic + x.article}>
                        <strong>
                          {x.topic} · #{x.article} · {x.cases} cases
                        </strong>
                        <br />
                        {x.path}
                      </p>
                    ))}
                  </details>
                </>
              )}
            </>
          )}
          <footer>
            <button
              disabled={busy || state.syncing || state.history.running}
              onClick={() => run(async () => notify(await api.runJob(state.accountId, 'index')))}
            >
              Reindex now
            </button>
            <button
              onClick={() => {
                settings(true)
                requestAnimationFrame(() =>
                  document.getElementById('knowledge-sources')?.scrollIntoView(),
                )
              }}
            >
              Manage sources
            </button>
          </footer>
        </Library>
      )}
      {prefs && (
        <Preferences
          proposal={proposal}
          error={error}
          snapshot={state}
          busy={busy}
          close={() => {
            if (!busy) {
              suggest(undefined)
              settings(false)
            }
          }}
          save={(v) =>
            protectEdits() &&
            run(async () => {
              if (v.mode !== 'demo' && v.provider !== 'demo') {
                const path = v[`${v.provider}Path`]
                const previous = s[`${v.provider}Path`]
                if (!path) throw Error('Enter the executable for ' + agentName[v.provider] + '.')
                if (v.provider !== s.provider || previous !== path)
                  await api.checkProvider(v.provider, path)
              }
              if (isDesk(v.mode) && v.key && !(v.mode === 'zendesk' && v.key.startsWith('oauth:'))) {
                if (!tenantOrigin(v.mode, v.host)) throw Error('Invalid tenant URL.')
                await api.testAccount({
                  mode: v.mode,
                  host: v.host,
                  department: v.department.trim(),
                  key: v.key,
                  label: account?.label || destination,
                })
              }
              await api.configure(v)
              suggest(undefined)
              settings(false)
              if (v.learnHistory) setLearning(true)
              setQueue(0)
              setDept('')
              reset()
              edit({})
              prompt({})
              notify('Settings saved')
            })
          }
        />
      )}
      {page === 'chat' && room?.account === state.accountId && (
        <React.Suspense fallback={<p>Opening team chat…</p>}>
          <TeamChat workspaceId={state.workspaceId} accountId={state.accountId} key={JSON.stringify([state.team.url,state.team.department,state.security?.epoch])} ticket={room.ticket} onCall={setOnCall} security={()=>showTeam(true)} close={backToInbox} />
        </React.Suspense>
      )}
      {management && (
        <Modal pose="checklist" title="Ticket actions" close={() => setManagement(undefined)}>
          {!write ? (
            <div className="ticketOps">
              <SupportInvitation />
              <p className="prefs">Enable live actions in Settings to change tickets.</p>
            </div>
          ) : state.accountId !== management.account ||
            ticket?.id !== management.t.id ||
            ticket.version !== management.t.version ? (
            <p className="prefs">Ticket changed. Close and review again.</p>
          ) : (
            <TicketActions
              ticket={management.t}
              initial={management.initial}
              state={state}
              submit={(op, stamp) => {
                setManagement(undefined)
                void run(async () => {
                  await api.manageTicket(management.account, ticket.id, ticket.version, op, stamp)
                  notify('Ticket updated.')
                })
              }}
            />
          )}
        </Modal>
      )}
      {approval && (
        <Modal
          pose={approval.action === 'send' ? 'plane' : 'checklist'}
          close={() => {
            if (!busy) approve(undefined)
          }}
          title={approval.action === 'send' ? 'Review replies' : resolveLabel + ' without replying?'}
        >
          <div className="scroll confirm">
            <p>
              {demo
                ? 'Simulation only. No emails will be sent.'
                : accountName(s.mode, approval.host) +
                  ' · ' +
                  (approval.action === 'send'
                    ? 'These replies will be sent to customers.'
                    : mail
                      ? 'These messages will be archived without sending a reply.'
                      : isDesk(s.mode)
                        ? 'No reply will be posted. ' +
                          sourceNames[s.mode] +
                          ' automations may still notify customers when tickets are resolved.'
                        : 'These tickets will be resolved without an email.')}
            </p>
            {approval.tickets.map((t) => (
              <article key={t.id}>
                <b>
                  {t.customer} · {t.subject}
                </b>
                <code>{t.id}</code>
                {t.status === 'review' && <p className="notice">{t.draft?.reason}</p>}
                <p>{approval.action === 'send' ? t.draft?.body : t.messages.at(-1)?.text}</p>
              </article>
            ))}
            {stale && <p className="error">A ticket changed. Cancel and review again.</p>}
          </div>
          <footer>
            <button disabled={busy} onClick={() => approve(undefined)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={busy || blocked || !!stale}
              onClick={() =>
                run(async () => {
                  const actions = approval.tickets.map(({ id, version }) => ({
                    id,
                    version,
                    action: approval.action,
                  }))
                  approve(undefined)
                  pick({})
                  const completed = new Set(actions.map((a) => a.id))
                  const adjacent = [...shown.slice(pos + 1), ...shown.slice(0, pos + 1)].find(
                    (t) => !completed.has(t.id),
                  )
                  await api.act(approval.accountId, actions)
                  if (current && completed.has(current.id) && adjacent) show(adjacent.id)
                })
              }
            >
              <Check />
              {demo ? 'Simulate ' : ''}
              {approval.action === 'send' ? 'Send' : resolveLabel} {approval.tickets.length}
            </button>
          </footer>
        </Modal>
      )}
      {prefs || approval ? null : alert}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(
  <PrivacyGate>
    <App />
  </PrivacyGate>,
)
