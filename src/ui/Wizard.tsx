import { TeamChat } from './TeamChat'
import { DesktopLock, useOrganization } from './Organization'
import { Mark } from './AgentBar'
import { DeskIcon } from './ProjectPicker'
import { departmentName } from '../core/departments'
import { agentPaths, binaries } from './providers'
import { DraftAhead } from './DraftAhead'
import { Bub } from './Bub'
import { useEffect, useRef, useState } from 'react'
import {
  Building2,
  MailPlus,
  Laptop,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  FolderOpen,
  FolderInput,
  Headphones,
  LoaderCircle,
  Plus,
  ShieldCheck,
  Terminal,
  Users,
  X,
} from 'lucide-react'
import type { Snapshot, NewAccount, NewProject, Project } from '../types'
import './wizard.css'
import {
  accountName,
  validScope,
  deskKey,
  isDesk,
  wizardHost,
  sourceNames,
  hostLabel,
  hostError,
  hostExample,
  scopeLabel,
  scopePlaceholder,
  scopeError,
  credentialError,
  isMail,
} from './desks'
import { DeskFields } from './DeskFields'
import { agentName, providers, detected, type Provider } from './providers'

type Props = {
  create?: boolean
  state: Snapshot
  close: (setup?: boolean) => void
  refresh: () => Promise<void>
}
type Step = 'welcome' | 'projects' | 'workspace' | 'agent' | 'accounts'
const steps = [
  { id: 'workspace', label: 'Project', icon: BookOpen },
  { id: 'agent', label: 'AI agent', icon: Terminal },
  { id: 'accounts', label: 'Helpdesks', icon: Headphones },
] as const
type SetupAccount = NewAccount & { choosing?: boolean; identifier: string; target: number }
const blank = (): SetupAccount => ({
  choosing: true,
  identifier: '',
  target: 10,
  mode: 'liveagent',
  host: '',
  key: '',
  label: '',
  department: '',
})
const absolute = (value: string) => /^(\/|[a-z]:[\\/])/i.test(value.trim())
const hostOrigin = (value: string) => {
  try {
    const url = new URL(value.includes('://') ? value.trim() : 'https://' + value.trim())
    if (
      url.protocol === 'https:' &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password
    )
      return url.origin
  } catch {
    /* The address is incomplete. */
  }
  return ''
}

export function Wizard({ state, close, refresh, create }: Props) {
  const organization = useOrganization()
  const hasProjects = state.projects.length > 0
  const workspace = organization.organizations.find((o) => o.id === state.workspaceId)
  const emptyWorkspace = !hasProjects && !!organization.selected
  const defaultProvider = providers.find((p) => detected(state, p)) ?? 'codex'
  const defaultPaths = (project?: Project) => agentPaths(state, project)
  const [chat,openChat]=useState(false)
  const [,call]=useState(false)
  const [sharing, setSharing] = useState(false)
  const [step, setStep] = useState<Step>(!hasProjects ? 'welcome' : create ? 'workspace' : 'projects')
  const [existing, setExisting] = useState<Project>()
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [provider, choose] = useState<Provider>(defaultProvider)
  const [paths, setPaths] = useState(() => defaultPaths())
  const path = paths[provider]
  const agent = agentName[provider]
  const [accounts, setAccounts] = useState<SetupAccount[]>([blank()])
  const [checked, setChecked] = useState<Set<NewAccount>>(new Set())
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])
  useEffect(() => {
    body.current?.scrollTo(0, 0)
    body.current?.querySelector<HTMLElement>('h1')?.focus()
  }, [step])

  const run = async (label: string, task: () => Promise<void>) => {
    setBusy(label)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method .*?: Error: /, '')
          : 'Something went wrong. Please try again.',
      )
    } finally {
      setBusy('')
    }
  }
  const go = (next: Step) => {
    setError('')
    setStep(next)
  }
  const start = (project?: Project) => {
    setExisting(project)
    setName(project?.name ?? '')
    setFolder(project?.knowledgeDir ?? '')
    choose(providers.find((id) => id === project?.provider) ?? defaultProvider)
    setPaths(defaultPaths(project))
    setAccounts([blank()])
    setChecked(new Set())
    go(project ? 'agent' : 'workspace')
  }
  const finish = (task: () => Promise<void>, setup = false) =>
    run('save', async () => {
      await task()
      await refresh()
      if (setup && workspace) {
        close()
        organization.open({})
      } else close(setup)
    })
  const save = (project: NewProject) =>
    finish(() => window.inbox.saveProject(project), sharing && project.provider !== 'demo')
  const connect = (intent: 'join' | 'create') =>
    organization.open({
      wizard: true,
      intent,
      continueWith: (org) => {
        start()
        setName(org.name.slice(0, 60))
        setSharing(true)
      },
    })
  const clean = ({ identifier, choosing, ...account }: SetupAccount): NewAccount => ({
    ...account,
    label:
      account.label.trim() ||
      account.host
        .trim()
        .replace(/^https?:\/\//, '')
        .replace(/\/$/, '') ||
      sourceNames[account.mode],
    host: isMail(account.mode)
      ? account.host
      : isDesk(account.mode)
        ? wizardHost(account.mode, account.host)
        : hostOrigin(account.host),
    knowledgeDir: account.knowledgeDir?.trim(),
    department: account.department.trim(),
    key:
      account.mode === 'zendesk' && state.zendeskOAuth
        ? account.key
        : deskKey(account.mode, account.key, identifier),
  })
  const valid =
    step === 'workspace'
      ? !!name.trim() && (!folder.trim() || absolute(folder))
      : step === 'agent'
        ? !!path.trim()
        : accounts.every(
            (a) =>
              (a.dailyDraftLimit === undefined ||
                (Number.isInteger(a.dailyDraftLimit) &&
                  a.dailyDraftLimit >= 1 &&
                  a.dailyDraftLimit <= 10000)) &&
              Number.isInteger(a.target) &&
              a.target >= 0 &&
              a.target <= 100 &&
              !a.choosing &&
              (!a.knowledgeDir?.trim() || absolute(a.knowledgeDir)) &&
              (isMail(a.mode)
                ? !!a.key
                : checked.has(a) ||
                  ((a.mode === 'liveagent' ||
                    (a.mode === 'zendesk' &&
                      state.zendeskOAuth &&
                      validScope(a.mode, a.department) &&
                      !!wizardHost(a.mode, a.host))) &&
                    !!a.host.trim() &&
                    a.key.startsWith('oauth:'))),
          )
  const submit = () => {
    if (step === 'workspace') return go('agent')
    if (step === 'agent')
      return run('check-agent', async () => {
        await window.inbox.checkProvider(provider, path.trim())
        go('accounts')
      })
    return save({
      id: existing?.id,
      name: name.trim(),
      knowledgeDir: folder.trim(),
      provider,
      codexPath:
        provider === 'codex'
          ? path.trim()
          : (existing?.codexPath ?? detected(state, 'codex') ?? 'codex'),
      kiroPath: provider === 'kiro' ? path.trim() : existing?.kiroPath,
      geminiPath: provider === 'gemini' ? path.trim() : existing?.geminiPath,
      opencodePath: provider === 'opencode' ? path.trim() : existing?.opencodePath,
      claudePath: provider === 'claude' ? path.trim() : existing?.claudePath,
      accounts: accounts.map(clean),
    })
  }
  const back =
    step === 'accounts'
      ? 'agent'
      : step === 'agent' && !existing
        ? 'workspace'
        : hasProjects
          ? 'projects'
          : 'welcome'
  const stepIndex = steps.findIndex((s) => s.id === step)

  return (
    <dialog
      className="ai-wizard"
      ref={dialog}
      aria-labelledby="setup-title"
      onCancel={(e) => {
        e.preventDefault()
        if (hasProjects && !busy) close()
      }}
    >
      {chat && workspace && emptyWorkspace ? <TeamChat accountId={state.accountId} workspaceId={workspace.id} close={()=>openChat(false)} security={()=>organization.open({wizard:true})} onCall={call}/> : <>
      <div className="w-top">
        <div className="brand">
          <Bub
            pose={
              (
                {
                  welcome: 'wave',
                  projects: 'folder',
                  workspace: 'wave',
                  agent: 'headset',
                  accounts: 'plug',
                } as const
              )[step]
            }
          />
          b3.inbox
          <DesktopLock />
        </div>
        {step !== 'welcome' && (
          <span className="setupScope truncate">{workspace?.name ?? 'Personal'}</span>
        )}
        {hasProjects && (
          <button
            className="icon"
            aria-label="Close project setup"
            disabled={!!busy}
            onClick={() => close()}
          >
            <X />
          </button>
        )}
      </div>
      <div className="w-stage">
        <div className="w-box">
          {step !== 'welcome' && step !== 'projects' && !existing && (
            <div className="w-steps">
              {steps.map(({ id, label, icon: Icon }, i) => (
                <div
                  key={id}
                  className={i <= stepIndex ? 'w-reached' : ''}
                  aria-current={step === id ? 'step' : undefined}
                >
                  <span>{i < stepIndex ? <Check /> : <Icon />}</span>
                  {label}
                </div>
              ))}
            </div>
          )}
          <div className="w-body" ref={body}>
            {step === 'welcome' && emptyWorkspace ? (
              <div className="w-welcome">
                <Bub pose="folder" />
                <h1 id="setup-title" tabIndex={-1}>
                  Your workspace
                </h1>
                <div className="w-spaces" role="group" aria-label="Choose workspace">
                  {[
                    ...organization.organizations,
                    { id: '', name: 'Personal', role: 'On this device' },
                  ].map((o) => {
                    const current = o.id === (state.workspaceId ?? '')
                    return (
                      <button
                        key={o.id}
                        data-workspace={o.id || 'personal'}
                        aria-pressed={current}
                        disabled={!!busy || organization.busy}
                        onClick={() => {
                          if (!current) void organization.switchTo(o.id || null)
                        }}
                      >
                        {o.id ? <Building2 /> : <Laptop />}
                        <span className="truncate" title={o.name}>
                          {o.name}
                        </span>
                        {current && <Check aria-label="Selected" />}
                      </button>
                    )
                  })}
                </div>
                <p>No projects in {workspace?.name ?? 'Personal'} on this device.</p>
                {workspace && <button data-team-chat onClick={()=>openChat(true)}><Users/><span><strong>Team chat</strong><small>Message your team in {workspace.name}.</small></span><ChevronRight/></button>}
                {workspace && organization.canMove && (
                  <button data-move-projects onClick={() => organization.move({ wizard: true })}>
                    <FolderInput />
                    <span>
                      <strong>Move personal projects</strong>
                      <small>Keep tickets and guides on this device.</small>
                    </span>
                    <ChevronRight />
                  </button>
                )}
                <button data-add-project onClick={() => start()}>
                  <Plus />
                  <span>
                    <strong>Add project</strong>
                    <small>Connect a help desk or mailbox.</small>
                  </span>
                  <ChevronRight />
                </button>
                <div className="w-orgManage">
                  <button className="link" onClick={() => organization.open({ wizard: true })}>
                    Manage organizations
                    {organization.invitations ? ' · ' + organization.invitations + ' invitations' : ''}
                  </button>
                </div>
              </div>
            ) : (
              step === 'welcome' && (
                <div className="w-welcome">
                  <Bub pose="wave" />
                  <h1 id="setup-title" tabIndex={-1}>
                    Welcome to b3.inbox
                  </h1>
                  <p>Connect your inbox. Let AI draft replies. You decide what to send.</p>
                  <button data-join onClick={() => connect('join')}>
                    <MailPlus />
                    <span>
                      <strong>
                        {organization.selected
                          ? 'Continue with ' + organization.selected.name
                          : 'Join an organization'}
                      </strong>
                      <small>
                        {organization.signedIn
                          ? 'Choose your team or accept an invitation.'
                          : 'Sign in with the Google account that received your invitation.'}
                      </small>
                    </span>
                    <ChevronRight />
                  </button>
                  <button data-create onClick={() => connect('create')}>
                    <Building2 />
                    <span>
                      <strong>Create an organization</strong>
                      <small>Start a workspace for your team with Google Workspace.</small>
                    </span>
                    <ChevronRight />
                  </button>
                  <button
                    data-personal
                    onClick={() => {
                      start()
                      setSharing(false)
                    }}
                  >
                    <Laptop />
                    <span>
                      <strong>Work on this computer</strong>
                      <small>Personal project · No team sharing</small>
                    </span>
                    <ChevronRight />
                  </button>
                </div>
              )
            )}
            {step === 'projects' && (
              <>
                <div className="w-row">
                  <h1 id="setup-title" tabIndex={-1}>
                    Projects
                  </h1>
                  <button className="primary" disabled={!!busy} onClick={() => start()}>
                    <Plus />
                    New project
                  </button>
                </div>
                <p>
                  Accounts keep separate ticket histories. Change or revoke folder access in account
                  settings.
                </p>
                {state.projects.map((p) => (
                  <div key={p.id} className="w-card">
                    <div className="w-row">
                      <strong>{p.name}</strong>
                      {p.provider !== 'demo' && (
                        <button className="link" disabled={!!busy} onClick={() => start(p)}>
                          <Plus />
                          Add account
                        </button>
                      )}
                    </div>
                    <p className="w-path">
                      {p.provider === 'demo'
                        ? 'Local demo'
                        : (agentName[p.provider] ?? 'Choose an agent') + ' · ' + p.knowledgeDir}
                    </p>
                    {p.accounts.map((a) => (
                      <button
                        key={a.id}
                        className="w-switch"
                        disabled={!!busy}
                        onClick={() =>
                          state.projectId === p.id && state.accountId === a.id
                            ? close()
                            : finish(() => window.inbox.switchAccount(p.id, a.id))
                        }
                      >
                        <DeskIcon mode={a.mode} />
                        <span>
                          {a.label}
                          <em>
                            {accountName(a.mode, a.host) || 'Sample tickets'}
                            {a.department &&
                              ' · ' +
                                departmentName(
                                  a.id === state.accountId ? state.departmentNames : undefined,
                                  a.department,
                                )}
                          </em>
                          {a.knowledgeDir && <em>Guides · {a.knowledgeDir}</em>}
                          {a.sharedDir && <em>Shared · {a.sharedDir}</em>}
                        </span>
                        {state.projectId === p.id && state.accountId === a.id && <b>Current</b>}
                        <ChevronRight />
                      </button>
                    ))}
                  </div>
                ))}
              </>
            )}
            {step === 'workspace' && (
              <>
                <h1 id="setup-title" tabIndex={-1}>
                  Create a project
                </h1>
                <p>Group related inboxes and guides in one place.</p>
                {workspace && !name && (
                  <button
                    className="link"
                    style={{ maxWidth: '100%' }}
                    onClick={() => setName(workspace.name)}
                  >
                    <Users />
                    <span className="truncate">Use {workspace.name} as project name</span>
                  </button>
                )}
                <label>
                  Project name
                  <input
                    placeholder="Acme Support"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <details>
                  <summary>Customize the guides folder</summary>
                  <label htmlFor="knowledge-path">Project guides</label>
                  <div className="w-row">
                    <input
                      id="knowledge-path"
                      placeholder="Automatic · ~/b3inbox/projects/"
                      value={folder}
                      onChange={(e) => setFolder(e.target.value)}
                    />
                    <button
                      disabled={!!busy}
                      onClick={() =>
                        run('folder', async () => {
                          const result = await window.inbox.chooseFolder()
                          if (result) setFolder(result)
                        })
                      }
                    >
                      <FolderOpen />
                      Browse
                    </button>
                  </div>
                  <p className="w-hint">
                    Leave blank to create a folder automatically. Each account gets separate guides
                    unless you choose to share.
                  </p>
                </details>
                <div className="w-info">
                  <ShieldCheck />
                  <span>
                    <strong>
                      {workspace ? workspace.name + ' · Local until you share' : 'Personal · Free'}
                    </strong>
                    Guides stay here until you choose to share them.
                  </span>
                </div>
              </>
            )}
            {step === 'agent' && (
              <>
                <h1 id="setup-title" tabIndex={-1}>
                  {existing ? 'Choose an agent for new accounts' : 'Connect your AI agent'}
                </h1>
                <p>Your agent receives ticket text and relevant guides. Only you can send replies.</p>
                <div
                  className="w-agents"
                  role="radiogroup"
                  aria-label={existing ? 'Agent for new accounts' : 'Project default agent'}
                >
                  {[...providers]
                    .sort((a, b) => Number(!!detected(state, b)) - Number(!!detected(state, a)))
                    .map((id) => (
                      <label
                        key={id}
                        className={'w-row w-provider' + (provider === id ? ' w-selected' : '')}
                      >
                        <input
                          type="radio"
                          name="agent"
                          value={id}
                          checked={provider === id}
                          disabled={!!busy}
                          onChange={() => {
                            choose(id)
                            setError('')
                          }}
                        />
                        <Mark id={id} />
                        <strong>{agentName[id]}</strong>
                        <span>{detected(state, id) ? 'Detected' : 'Not detected'}</span>
                      </label>
                    ))}
                </div>
                <details key={provider} open={!detected(state, provider)}>
                  <summary>
                    {detected(state, provider) ? 'Change app location' : 'Locate ' + agent}
                  </summary>
                  {!detected(state, provider) && (
                    <p>
                      Install and sign in to {agent} on this computer first. If it’s already installed,
                      enter its command or full path.
                    </p>
                  )}
                  <label>
                    {agent + ' executable'}
                    <input
                      spellCheck={false}
                      disabled={!!busy}
                      value={path}
                      placeholder={binaries[provider]}
                      onChange={(e) => {
                        setError('')
                        setPaths({ ...paths, [provider]: e.target.value })
                      }}
                    />
                  </label>
                </details>
                <p className="w-hint">
                  We’ll check {agent} without sending ticket data.{' '}
                  {existing ? 'Only new accounts use this choice.' : 'Change agents later in Settings.'}
                </p>
              </>
            )}
            {step === 'accounts' && (
              <>
                <h1 id="setup-title" tabIndex={-1}>
                  {existing ? 'Add accounts to ' + existing.name : 'Connect your helpdesk'}
                </h1>
                <p>Choose a helpdesk or mailbox. Sending starts disabled.</p>
                {sharing && !!workspace?.grants.length && (
                  <div className="w-info">
                    <Users />
                    <span>
                      <strong>Assigned by {workspace.name}</strong>
                      {workspace.grants.map((g) => g.host).join(' · ')}
                    </span>
                  </div>
                )}
                {accounts.map((a, i) => {
                  const target = clean(a)
                  const tested = checked.has(a)
                  const mail = isMail(a.mode)
                  const registered =
                    a.mode === 'outlook' ? state.outlookConfigured : state.gmailConfigured
                  const mailProvider = a.mode === 'outlook' ? 'Microsoft' : 'Google'
                  const desk = isDesk(a.mode)
                  const zendeskOAuth = a.mode === 'zendesk' && state.zendeskOAuth
                  const validGroup = !desk || validScope(a.mode, a.department)
                  const shared = [...state.projects.flatMap((project) => project.accounts), ...accounts]
                    .filter(
                      (other) =>
                        other !== a &&
                        other.knowledgeDir &&
                        other.knowledgeDir === a.knowledgeDir?.trim(),
                    )
                    .map((other) => other.label || 'another account')
                  const update = (patch: Partial<SetupAccount>) => {
                    setError('')
                    const updated = { ...a, ...patch }
                    const verified = new Set([...checked].filter((value) => value !== a))
                    if (
                      tested &&
                      Object.keys(patch).every(
                        (k) =>
                          k === 'choosing' ||
                          k === 'label' ||
                          k === 'knowledgeDir' ||
                          k === 'target' ||
                          k === 'dailyDraftLimit',
                      )
                    )
                      verified.add(updated)
                    setChecked(verified)
                    setAccounts(accounts.map((item) => (item === a ? updated : item)))
                  }
                  const testButton = (
                    <div className="w-row w-test">
                      <span>
                        {tested ? (
                          <>
                            <CircleCheck />
                            Connected
                          </>
                        ) : a.host && !target.host ? (
                          desk ? (
                            hostError(a.mode)
                          ) : (
                            'Use an HTTPS host without a path.'
                          )
                        ) : !validGroup ? (
                          scopeError(a.mode)
                        ) : desk && a.key && !target.key ? (
                          credentialError(a.mode)
                        ) : (
                          accountName(a.mode, target.host)
                        )}
                      </span>
                      <button
                        disabled={!target.host || !target.label || !target.key || !validGroup}
                        onClick={() =>
                          run('test' + i, async () => {
                            await window.inbox.testAccount(target)
                            setChecked(new Set([...checked, a]))
                          })
                        }
                      >
                        {busy === 'test' + i && <LoaderCircle className="spin" />}Test connection
                      </button>
                    </div>
                  )
                  return (
                    <fieldset disabled={!!busy} className="w-card" key={i}>
                      <div className="w-row">
                        {!a.choosing && <DeskIcon mode={a.mode} />}
                        <strong>{a.choosing ? 'Account ' + (i + 1) : sourceNames[a.mode]}</strong>
                        {!a.choosing && (
                          <button className="link" onClick={() => update({ choosing: true })}>
                            Change
                          </button>
                        )}
                        {accounts.length > 1 && (
                          <button
                            className="icon"
                            aria-label={'Remove account ' + (i + 1)}
                            onClick={() => {
                              setAccounts(accounts.filter((item) => item !== a))
                              setChecked(new Set([...checked].filter((value) => value !== a)))
                              setError('')
                            }}
                          >
                            <X />
                          </button>
                        )}
                      </div>
                      {a.choosing ? (
                        <div
                          className="w-sources"
                          role="group"
                          aria-label={'Provider for account ' + (i + 1)}
                        >
                          {(
                            [
                              'liveagent',
                              'zendesk',
                              'freshdesk',
                              'freshservice',
                              'intercom',
                              'helpscout',
                              'jira',
                              'gmail',
                              'outlook',
                            ] as const
                          ).map((mode) => (
                            <button
                              type="button"
                              key={mode}
                              data-source={mode}
                              onClick={() => {
                                if (
                                  mode !== a.mode &&
                                  a.key &&
                                  !confirm('Changing provider clears the current connection. Continue?')
                                )
                                  return
                                update(
                                  mode === a.mode
                                    ? { choosing: false }
                                    : {
                                        ...blank(),
                                        choosing: false,
                                        target: a.target,
                                        dailyDraftLimit: a.dailyDraftLimit,
                                        mode,
                                        knowledgeDir: '',
                                      },
                                )
                              }}
                            >
                              <DeskIcon mode={mode} />
                              {mode === 'jira' ? 'Jira Service Management' : sourceNames[mode]}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <>
                          {mail ? (
                            <>
                              {!a.key && (
                                <p className="w-hint" role="status">
                                  {registered
                                    ? 'Choose your account in the browser and approve access to read, reply to and organize email.'
                                    : mailProvider +
                                      ' sign-in is unavailable in this build. Ask your administrator for a version with ' +
                                      sourceNames[a.mode] +
                                      ' enabled.'}
                                </p>
                              )}
                              {a.mode === 'gmail' && registered && (
                                <p className="w-hint">
                                  {state.privateGmail
                                    ? 'Your organization connects directly to Google. Gmail tokens stay off b3.inbox servers.'
                                    : 'With b3.inbox sign-in, our server processes Google tokens during connection and renewal without saving them. Your desktop connects directly to Gmail for email.'}
                                </p>
                              )}
                              {a.key && (
                                <div className="w-test">
                                  <span>
                                    <CircleCheck />
                                    {a.host}
                                  </span>
                                </div>
                              )}
                              <button
                                className="primary"
                                disabled={!registered}
                                onClick={() =>
                                  run(a.mode + i, async () => {
                                    const { email, handle } =
                                      a.mode === 'outlook'
                                        ? await window.inbox.authorizeOutlook()
                                        : await window.inbox.authorizeGmail()
                                    update({
                                      label: email,
                                      host: email,
                                      key: handle,
                                      department: '',
                                      ...(a.host && a.host !== email ? { knowledgeDir: '' } : {}),
                                    })
                                  })
                                }
                              >
                                {busy === a.mode + i && <LoaderCircle className="spin" />}
                                {busy === a.mode + i
                                  ? 'Waiting for ' + mailProvider + '…'
                                  : a.key
                                    ? 'Change ' + mailProvider + ' account'
                                    : 'Sign in with ' + mailProvider}
                              </button>
                            </>
                          ) : (
                            <>
                              <label>
                                {hostLabel(a.mode)}
                                <input
                                  value={a.host}
                                  placeholder={hostExample(a.mode)}
                                  inputMode={a.mode === 'helpscout' ? 'numeric' : undefined}
                                  spellCheck={false}
                                  onChange={(e) =>
                                    update({
                                      host: e.target.value,
                                      key: '',
                                      identifier: '',
                                      ...(a.key ? { knowledgeDir: '' } : {}),
                                    })
                                  }
                                />
                              </label>
                              <div className="w-pair">
                                <label>
                                  Account name · Optional
                                  <input
                                    value={a.label}
                                    placeholder={a.host || sourceNames[a.mode]}
                                    onChange={(e) => update({ label: e.target.value })}
                                  />
                                </label>
                                {a.mode !== 'helpscout' && (
                                  <label>
                                    {scopeLabel(a.mode)}
                                    <input
                                      value={a.department}
                                      placeholder={scopePlaceholder(a.mode)}
                                      required={a.mode === 'jira'}
                                      inputMode={desk ? 'numeric' : undefined}
                                      aria-invalid={!validGroup}
                                      onChange={(e) => update({ department: e.target.value })}
                                    />
                                  </label>
                                )}
                              </div>
                              {desk && !zendeskOAuth ? (
                                <>
                                  <DeskFields
                                    mode={a.mode}
                                    identifier={a.identifier}
                                    secret={a.key}
                                    disabled={!target.host}
                                    onIdentifier={(identifier) => update({ identifier })}
                                    onSecret={(key) => update({ key })}
                                  />
                                  {testButton}
                                </>
                              ) : (
                                <>
                                  {zendeskOAuth && a.host && !target.host && (
                                    <p className="w-hint">
                                      Use https://your-team.zendesk.com without a path.
                                    </p>
                                  )}
                                  {!validGroup && (
                                    <p className="w-hint">
                                      Enter a positive group ID without leading zeros.
                                    </p>
                                  )}
                                  <button
                                    disabled={!target.host || !validGroup || !!busy}
                                    onClick={() =>
                                      run('oauth' + i, async () => {
                                        const handle = zendeskOAuth
                                          ? (await window.inbox.authorizeZendesk(target.host)).handle
                                          : await window.inbox.authorizeLiveAgent(target.host)
                                        update({
                                          key: handle,
                                          label: target.label,
                                        })
                                      })
                                    }
                                  >
                                    {busy === 'oauth' + i
                                      ? 'Waiting for ' + sourceNames[a.mode] + '…'
                                      : a.key.startsWith('oauth:')
                                        ? 'Authorized · Reconnect'
                                        : 'Connect with ' + sourceNames[a.mode]}
                                  </button>
                                  {a.mode === 'liveagent' && (
                                    <details>
                                      <summary>Use a REST API key instead</summary>
                                      <label>
                                        API key
                                        <input
                                          value={a.key.startsWith('oauth:') ? '' : a.key}
                                          type="password"
                                          autoComplete="new-password"
                                          placeholder="LiveAgent REST API v3 key"
                                          disabled={!target.host || !!busy}
                                          onChange={(e) => update({ key: e.target.value })}
                                        />
                                      </label>
                                      {testButton}
                                    </details>
                                  )}
                                </>
                              )}
                            </>
                          )}
                          <details className="w-options">
                            <summary>
                              Knowledge folder · {a.knowledgeDir ? 'Custom' : 'Automatic'}
                            </summary>
                            <p className="w-hint">
                              Automatic creates a separate folder in ~/b3inbox/projects/ for this
                              account.
                            </p>
                            <label htmlFor={'guides-' + i}>Use existing guides</label>
                            <div className="w-row">
                              <input
                                id={'guides-' + i}
                                value={a.knowledgeDir || ''}
                                placeholder="Automatic · Private to this account"
                                onChange={(e) => update({ knowledgeDir: e.target.value })}
                              />
                              <button
                                onClick={() =>
                                  run('folder' + i, async () => {
                                    const result = await window.inbox.chooseFolder()
                                    if (result) update({ knowledgeDir: result })
                                  })
                                }
                              >
                                <FolderOpen />
                                Browse
                              </button>
                            </div>
                            {folder.trim() && (
                              <label className="w-check">
                                <input
                                  type="checkbox"
                                  checked={a.knowledgeDir === folder.trim()}
                                  onChange={(e) =>
                                    update({ knowledgeDir: e.target.checked ? folder.trim() : '' })
                                  }
                                />
                                <span>Use project folder · {folder.trim()}</span>
                              </label>
                            )}
                            {shared.length > 0 && (
                              <p className="w-hint">
                                This folder also supplies guides to {shared.join(', ')}. Ticket histories
                                remain separate.
                              </p>
                            )}
                          </details>
                          <details className="w-options">
                            <summary>
                              Drafts · {a.target ? a.target + ' ahead' : 'On demand'}
                              {a.dailyDraftLimit ? ' · ' + a.dailyDraftLimit + ' requests/day' : ''}
                            </summary>
                            <DraftAhead
                              id={'draft-ahead-' + i}
                              value={a.target}
                              daily={a.dailyDraftLimit}
                              setDaily={(dailyDraftLimit) => update({ dailyDraftLimit })}
                              change={(target) => update({ target })}
                            />
                          </details>
                        </>
                      )}
                    </fieldset>
                  )
                })}
                {accounts.every((a) => !a.choosing) && (
                  <>
                    <button
                      className="link"
                      disabled={!!busy || !valid || accounts.length >= 25}
                      onClick={() => {
                        setAccounts([...accounts, blank()])
                        requestAnimationFrame(() =>
                          body.current
                            ?.querySelector<HTMLInputElement>('fieldset:last-of-type [data-source]')
                            ?.focus(),
                        )
                      }}
                    >
                      <Plus />
                      Add another account
                    </button>
                    {workspace && (
                      <label className="w-sharing">
                        <Users size={19} aria-hidden="true" />
                        <span>
                          Review sharing with {workspace.name}
                          <small>
                            Opens setup only. Nothing is shared until you choose what to share.
                          </small>
                        </span>
                        <input
                          type="checkbox"
                          checked={sharing}
                          onChange={(e) => setSharing(e.target.checked)}
                        />
                      </label>
                    )}
                  </>
                )}
              </>
            )}
          </div>
          {error && (
            <div role="alert" className="w-error">
              <CircleAlert />
              {error}
            </div>
          )}
          {step !== 'welcome' && (
            <div className="w-actions">
              {step !== 'projects' && (
                <button disabled={!!busy} onClick={() => go(back)}>
                  <ArrowLeft />
                  Back
                </button>
              )}
              {step !== 'projects' && (
                <button className="primary" disabled={!!busy || !valid} onClick={submit}>
                  {(busy === 'save' || busy === 'check-agent') && <LoaderCircle className="spin" />}
                  {busy === 'check-agent'
                    ? 'Checking ' + agent
                    : step === 'accounts'
                      ? existing
                        ? 'Save accounts'
                        : 'Create project'
                      : 'Continue'}
                  <ArrowRight />
                </button>
              )}
              {step === 'projects' && hasProjects && (
                <button disabled={!!busy} onClick={() => close()}>
                  Done
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </>}
    </dialog>
  )
}
