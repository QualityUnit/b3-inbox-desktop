import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  Building2,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Laptop,
  FolderInput,
  KeyRound,
  LoaderCircle,
  LogOut,
  LockKeyhole,
  MailPlus,
  Monitor,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react'
import type { OrganizationAction, OrganizationView, Snapshot } from '../types'
import { Bub } from './Bub'
import { usePrivacy } from './PrivacyGate'
import { OrganizationAccess } from './OrganizationAccess'
import google from './assets/google-signin.svg'
import './organization.css'

type Entry = {
  guard?: () => boolean
  configure?: () => void
  switchAccount?: (project: string, account: string) => Promise<void>
  security?: () => void
  wizard?: boolean
  intent?: 'join' | 'create'
  continueWith?: (org: Selection) => void
}
type Selection = OrganizationView['organizations'][number]
const Context = createContext<{
  selected?: Selection
  signedIn: boolean
  busy: boolean
  email?: string
  organizations: Selection[]
  projectAction: (action: Extract<OrganizationAction,{type:"connect"|"assign"}>) => Promise<void>
  canMove: boolean
  move: (entry: Entry) => void
  switchTo: (workspace: string | null) => Promise<void>
  lock?: () => void
  invitations: number
  open: (entry: Entry) => void
} | null>(null)
export function useOrganization() {
  const org = useContext(Context)
  if (!org) throw Error('Missing organization provider')
  return org
}

export function DesktopLock() {
  const { lock } = useOrganization()
  if (!lock) return null
  return (
    <button
      type="button"
      className="desktopLock icon"
      aria-label="Lock desktop"
      aria-keyshortcuts="Control+Shift+L Meta+Shift+L"
      title="Lock desktop · Ctrl/⌘ Shift L · Unsaved edits will be discarded"
      onClick={lock}
    >
      <LockKeyhole />
    </button>
  )
}

export function OrganizationButton({ disabled, ...entry }: Entry & { disabled?: boolean }) {
  const { selected, signedIn, invitations, open } = useOrganization()
  return (
    <button
      type="button"
      className="orgTrigger"
      aria-haspopup="dialog"
      title={signedIn ? 'Manage organizations and devices' : 'Sign in to your organization'}
      disabled={disabled}
      onClick={() => open(entry)}
    >
      {signedIn ? <Building2 /> : <img alt="" src={google} />}
      <span className="truncate">
        {signedIn ? (selected?.name ?? 'Organizations') : 'Sign in with Google'}
      </span>
      {invitations ? <b>{invitations}</b> : signedIn && <ChevronsUpDown />}
    </button>
  )
}

type Page = 'move' | 'home' | 'devices' | 'create' | 'invite' | 'signOut' | 'revoke' | 'switch'
const disconnectMessage =
  'Leaving this workspace pauses sync. You may need to reconnect when you return.'
type Confirm = { id: string; name: string }
export function OrganizationProvider({
  state,
  refresh,
  children,
}: {
  state: Snapshot
  refresh: () => Promise<void>
  children: ReactNode
}) {
  const [view, setView] = useState<OrganizationView>()
  const [entry, setEntry] = useState<Entry>()
  const [page, setPage] = useState<Page>('home')
  const [switching, showList] = useState(false)
  const [target, setTarget] = useState<Confirm>()
  const [input, edit] = useState('')
  const [error, warn] = useState('')
  const [busy, working] = useState('')
  const [moving, chooseProjects] = useState<string[]>([])
  const [code, setCode] = useState('')
  const [notice, report] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const epoch = useRef(0)
  const selected = view?.organizations.find((o) => o.id === view.selected)
  const active = !!view?.signedIn
  const privacy = usePrivacy()
  const lock = privacy.managed || (active && view?.organizations.length) ? privacy.lock : undefined
  useEffect(() => {
    if (!lock) return
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'l') {
        e.preventDefault()
        e.stopPropagation()
        lock()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [lock])
  const access = view?.permissions
  const organizationSync = !!state.workspaceId && !!state.team.url && state.team.mode === 'cloud'
  const personal = state.personalProjects ?? []
  const canMove = !!(active && selected && access?.desktop && personal.length)
  function showMove() {
    go('move')
    chooseProjects(personal.filter((p) => p.id === state.projectId).map((p) => p.id))
  }
  function move(source: Entry) {
    if (!canMove || busy) return
    setEntry(source)
    showMove()
  }
  const privileges = [
    access?.desktop && 'Desktop sync',
    access?.directory && 'Member directory',
    access?.reports && 'Usage reports',
  ]
    .filter(Boolean)
    .join(' · ')
  const choices = !selected || switching ? view?.organizations : [selected]

  function go(next: Page, item?: Confirm) {
    setPage(next)
    showList(false)
    setTarget(item)
    edit('')
    report('')
    warn('')
  }
  // Main refreshes access in the background. Never interrupt a pending sign-in
  // or replace a newer IPC reply with an older cache read.
  useEffect(() => {
    if (busy) return
    let alive = true
    const n = epoch.current
    const read = () =>
      void window.inbox
        .organization()
        .then((data) => {
          if (!alive || n !== epoch.current) return
          setView(data)
          if (active && !data.signedIn) {
            go('home')
            warn('Your session ended. Sign in again to continue.')
            void refresh().catch(() => {})
          }
        })
        .catch(() => {})
    read()
    if (!active)
      return () => {
        alive = false
      }
    const timer = setInterval(read, 60_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [busy, active])
  useEffect(() => {
    if (!view?.expires || !active) return
    const n = epoch.current
    const timer = setTimeout(
      () => {
        if (n !== epoch.current) return
        setView(undefined)
        go('home')
        warn('Your session expired. Sign in again to continue.')
        void refresh().catch(() => {})
      },
      Math.max(0, view.expires - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [active, view, busy])
  useEffect(() => {
    if (!entry) return
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [entry])
  useEffect(() => {
    if (busy !== 'signIn') return
    const n = epoch.current
    const poll = () =>
      void window.inbox
        .organization()
        .then((data) => {
          if (n === epoch.current && data.pendingCode) setCode(data.pendingCode)
        })
        .catch(() => {})
    poll()
    const timer = setInterval(poll, 500)
    return () => clearInterval(timer)
  }, [busy])
  useEffect(() => {
    const body = dialog.current?.querySelector<HTMLElement>('.orgBody')
    body?.scrollTo(0, 0)
    body?.querySelector<HTMLElement>('[data-first]')?.focus()
  }, [page, active, selected?.id, entry, error, notice])
  function message(e: unknown) {
    return e instanceof Error
      ? e.message.replace(/^Error invoking remote method .*?: Error: /, '')
      : 'Please try again.'
  }
  async function run(action: OrganizationAction, source = entry) {
    if (
      selected &&
      organizationSync &&
      (action.type === 'accept' || action.type === 'create') &&
      !window.confirm('Continue in the new organization? ' + disconnectMessage)
    )
      return
    const n = ++epoch.current
    warn('')
    report('')
    working(action.type)
    setCode('')
    try {
      const next = await window.inbox.organization(action)
      if (n !== epoch.current) return
      setView(next)
      if (source && !source.wizard && ['signIn', 'accept', 'switch', 'create'].includes(action.type)) {
        // Release callbacks closing over the previous workspace after the transition.
        setEntry({})
      }
      const first = action.type === 'signIn' || (action.type === 'refresh' && source !== entry)
      go(
        first && source?.intent === 'create' && next.signedIn && next.canCreate !== false
          ? 'create'
          : action.type === 'revoke' && next.signedIn
            ? 'devices'
            : 'home',
      )
      if (first && source?.intent === 'create' && next.canCreate === false)
        report(
          'This account can’t start another organization. Choose a team below or sign in with another eligible Google Workspace account.',
        )
      if (first && source?.intent === 'join' && next.organizations.length > 1) showList(true)
      if (action.type === 'switch' && !source && !next.permissions?.desktop) setEntry({})
      if (action.type === 'connect')
        report(
          action.sharing.drafts || action.sharing.knowledge
            ? 'Encrypted sync started.'
            : 'Chat connected. Turn on chat in Team chat.',
        )
      if (action.type === 'accept') report('Invitation accepted.')
      if (action.type === 'assign') report('Helpdesk access added.')
      if (action.type === 'revoke') report('Device disconnected.')
      if (action.type === 'signOut' || action.type === 'cancel') setEntry(undefined)
      await refresh()
    } catch (e) {
      if (n !== epoch.current) return
      if (!source) setEntry({})
      warn(message(e))
      try {
        const cached = await window.inbox.organization()
        if (n === epoch.current) setView(cached)
      } catch {
        /* Keep the retry option available. */
      }
    } finally {
      if (n === epoch.current) working('')
    }
  }
  async function switchTo(workspace: string | null) {
    if (busy || (state.workspaceId || null) === workspace) return
    if (workspace && workspace === selected?.id && !access?.desktop) {
      open({})
      return
    }
    if (workspace && workspace !== selected?.id) {
      const org = view?.organizations.find((o) => o.id === workspace)
      if (!org) return
      if (organizationSync && !window.confirm('Switch to ' + org.name + '? ' + disconnectMessage)) return
      await run({ type: 'switch', id: workspace })
      return
    }
    working('switchWorkspace')
    warn('')
    try {
      await window.inbox.switchWorkspace(workspace)
      await refresh()
      setEntry(undefined)
    } catch (e) {
      warn(message(e))
      setEntry({})
    } finally {
      working('')
    }
  }
  async function transfer() {
    if (!canMove || !selected || !moving.length || busy || (entry?.guard && !entry.guard())) return
    working('move')
    warn('')
    try {
      await window.inbox.moveProjects(selected.id, moving)
      await refresh()
      setEntry(undefined)
      chooseProjects([])
    } catch (e) {
      const reason = message(e)
      if (reason !== 'Move cancelled.') warn(reason)
    } finally {
      working('')
    }
  }
  function open(source: Entry) {
    if (busy) return
    go('home')
    setEntry(source)
    void run({ type: active ? 'refresh' : 'signIn' }, source)
  }
  function close() {
    if (busy === 'signIn') void run({ type: 'cancel' })
    else if (!busy) {
      go('home')
      setEntry(undefined)
    }
  }
  const heading = {
    move: 'Move personal projects',
    home: active ? 'Organizations' : 'Sign in with Google',
    devices: 'Connected devices',
    create: 'New organization',
    invite: 'Join an organization',
    signOut: 'Sign out of this computer?',
    revoke: 'Disconnect device?',
    switch: 'Switch organization?',
  }[page]
  const invitation = input
    .trim()
    .match(
      /^(?:https:\/\/dashboard\.b3inbox\.com\/invite#)?([a-z0-9][a-z0-9_-]{0,62}\.[A-Za-z0-9_-]{43})$/,
    )?.[1]
  return (
    <Context.Provider
      value={{
        selected,
        lock,
        signedIn: active,
        invitations: view?.invitations.length ?? 0,
        open,
        busy: !!busy,
        email: view?.email,
        organizations: view?.organizations ?? [],
        projectAction: async action=>{
          if(busy || !selected || selected.id!==state.workspaceId || action.accountId!==state.accountId) throw Error('Reopen sharing for the current project.')
          const n=++epoch.current
          working(action.type)
          try{
            const next=await window.inbox.organization(action)
            if(n!==epoch.current||next.selected!==selected.id)throw Error('Workspace changed.')
            setView(next)
            await refresh()
          }finally{if(n===epoch.current)working('')}
        },
        switchTo,
        canMove,
        move,
      }}
    >
      {(!state.projects.length && entry && !entry.wizard) ||
      ((!!state.projects.length || !entry?.wizard) &&
        (['switch', 'signIn', 'accept', 'create', 'signOut', 'switchWorkspace', 'move'].includes(busy) ||
          (state.workspaceId && state.workspaceId !== selected?.id))) ? (
        <main className="empty" role="status">
          Opening workspace…
        </main>
      ) : (
        children
      )}
      {entry && (
        <dialog
          ref={dialog}
          className="orgDialog"
          aria-labelledby="orgTitle"
          onCancel={(e) => {
            e.preventDefault()
            close()
          }}
        >
          <header>
            {page !== 'home' ? (
              <button
                className="icon"
                aria-label="Back"
                disabled={!!busy}
                onClick={() => go(page === 'revoke' ? 'devices' : 'home')}
              >
                <ArrowLeft />
              </button>
            ) : (
              <Bub pose={active ? 'folder' : 'key'} />
            )}
            <div>
              <h2 id="orgTitle">{heading}</h2>
              {active && <p>{view?.email}</p>}
            </div>
            {active && page === 'home' && (
              <button
                className="icon"
                title="Refresh organizations"
                aria-label="Refresh organizations"
                disabled={!!busy}
                onClick={() => run({ type: 'refresh' })}
              >
                <RefreshCw className={busy === 'refresh' ? 'spin' : ''} />
              </button>
            )}
            <button
              className="icon"
              aria-label="Close organizations"
              disabled={!!busy && busy !== 'signIn'}
              onClick={close}
            >
              <X />
            </button>
          </header>
          <div className="orgBody">
            {error && (
              <p className="orgError" role="alert">
                {error}
              </p>
            )}
            {notice && (
              <p className="orgNote" role="status">
                <Check />
                {notice}
              </p>
            )}
            {busy === 'signIn' ? (
              <div className="orgWait" role="status">
                <LoaderCircle className="spin" />
                <strong>Continue in your browser</strong>
                {entry.intent === 'join' && <p>Use the email address your team invited.</p>}
                {code && (
                  <>
                    <p>Only approve if this code matches.</p>
                    <code>{code}</code>
                  </>
                )}
                <p>Joining an organization locks this desktop to your Google account.</p>
                <button onClick={close}>Cancel sign-in</button>
              </div>
            ) : !view?.signedIn ? (
              <div className="orgWait">
                <button disabled={!!busy} onClick={() => run({ type: 'signIn' })}>
                  <img alt="" src={google} />
                  Sign in with Google
                </button>
                <button disabled={!!busy} className="link" onClick={close}>
                  Continue without signing in
                </button>
              </div>
            ) : (
              <fieldset disabled={!!busy}>
                {page === 'move' && selected && (
                  <section>
                    <h3>
                      <FolderInput /> Personal → {selected.name}
                    </h3>
                    <p>
                      These projects will open only in {selected.name}. Moving keeps data on this device.
                      Sharing is a separate step.
                    </p>
                    {canMove ? (
                      <>
                        {personal.length > 1 && (
                          <label className="moveRow all">
                            <input
                              type="checkbox"
                              checked={personal.every((p) => moving.includes(p.id))}
                              onChange={(e) =>
                                chooseProjects(e.target.checked ? personal.map((p) => p.id) : [])
                              }
                            />
                            <strong>Entire personal workspace</strong>
                          </label>
                        )}
                        <div className="moveProjects">
                          {personal.map((p) => (
                            <label key={p.id} className="moveRow">
                              <input
                                type="checkbox"
                                checked={moving.includes(p.id)}
                                onChange={(e) =>
                                  chooseProjects(
                                    e.target.checked
                                      ? [...moving, p.id]
                                      : moving.filter((id) => id !== p.id),
                                  )
                                }
                              />
                              <span>
                                <strong>{p.name}</strong>
                                <small>
                                  {p.accounts} {p.accounts === 1 ? 'account' : 'accounts'}
                                </small>
                              </span>
                            </label>
                          ))}
                        </div>
                        <div className="orgActions">
                          <button onClick={close}>Cancel</button>
                          <button
                            className="primary"
                            data-review-move
                            disabled={
                              !moving.length || moving.some((id) => !personal.some((p) => p.id === id))
                            }
                            onClick={transfer}
                          >
                            Review move ({moving.length})
                          </button>
                        </div>
                      </>
                    ) : (
                      <p>No eligible projects to move.</p>
                    )}
                  </section>
                )}
                {page === 'home' && (
                  <>
                    {!!view.invitations.length && (
                      <section>
                        <h3>Invitations</h3>
                        {!lock && (
                          <p>Joining an organization locks this desktop to your Google account.</p>
                        )}
                        {view.invitations.map((i) => (
                          <div key={i.id} className="orgItem">
                            <MailPlus />
                            <div>
                              <strong>{i.name}</strong>
                              <p>{i.role}</p>
                            </div>
                            <button onClick={() => run({ type: 'accept', id: i.id })}>
                              Accept invitation
                            </button>
                          </div>
                        ))}
                      </section>
                    )}
                    {view.organizations.length ? (
                      <section>
                        {!selected && <h3>Choose an organization</h3>}
                        {choices?.map((o) => (
                          <button
                            key={o.id}
                            className="orgItem"
                            aria-pressed={o.id === selected?.id}
                            aria-expanded={
                              o.id === selected?.id && view.organizations.length > 1
                                ? switching
                                : undefined
                            }
                            onClick={() => {
                              if (o.id === selected?.id) return showList(!switching)
                              if (selected && organizationSync) go('switch', o)
                              else void run({ type: 'switch', id: o.id })
                            }}
                          >
                            <Building2 />
                            <div>
                              <strong>{o.name}</strong>
                              {view.organizations.some(
                                (another) => another.id !== o.id && another.name === o.name,
                              ) && <p>{o.id}</p>}
                              <p>
                                {o.id === selected?.id && access?.roles.length
                                  ? access.roles.join(' · ')
                                  : o.role}
                              </p>
                            </div>
                            {o.id === selected?.id ? (
                              view.organizations.length > 1 ? (
                                <span>{switching ? 'Hide list' : 'Switch'}</span>
                              ) : (
                                <Check />
                              )
                            ) : (
                              <ChevronRight />
                            )}
                          </button>
                        ))}
                        {selected && access && <p>{privileges || 'Membership only'}</p>}
                      </section>
                    ) : (
                      <p>
                        {view.canCreate === false
                          ? 'Ask your team for an invitation or paste the link from your email.'
                          : 'No organizations yet. Join your team or create one.'}
                      </p>
                    )}
                    <div className="orgActions">
                      {!entry.intent && (
                        <button
                          onClick={() =>
                            void window.inbox
                              .accountPasskeys()
                              .catch(() =>
                                warn('Could not open passkeys. Visit dashboard.b3inbox.com/passkeys.'),
                              )
                          }
                          title="Manage desktop and cloud sign-in in your browser"
                        >
                          <KeyRound />
                          Passkeys
                        </button>
                      )}
                      {view.canCreate !== false && (
                        <button onClick={() => go('create')}>
                          <Plus />
                          New organization
                        </button>
                      )}
                      <button onClick={() => go('invite')}>
                        <MailPlus />
                        Use invitation link
                      </button>
                    </div>
                    {canMove && !entry.intent && (
                      <section>
                        <button className="orgItem" data-move-projects onClick={showMove}>
                          <FolderInput />
                          <div>
                            <strong>Move personal projects to {selected?.name}</strong>
                            <p>Keep data local. Choose what to share later.</p>
                          </div>
                          <ChevronRight />
                        </button>
                      </section>
                    )}
                    {selected && access?.desktop === false && (
                      <p>
                        Your role doesn’t include desktop sync. Ask an owner for desktop access to share
                        drafts.
                      </p>
                    )}
                    {selected && !access && (
                      <p>Access details unavailable. Refresh to check your permissions.</p>
                    )}
                    {entry.intent && selected && access?.desktop && (
                      <section>
                        {selected.grants.length > 0 && (
                          <p>Assigned helpdesks · {selected.grants.map((g) => g.host).join(', ')}</p>
                        )}
                        <button
                          className="primary"
                          onClick={() => {
                            close()
                            entry.continueWith?.(selected)
                          }}
                        >
                          Continue with {selected.name}
                        </button>
                      </section>
                    )}
                    {selected &&
                      access?.desktop &&
                      state.workspaceId === selected.id &&
                      !entry.intent &&
                      !state.projects.length && <button onClick={close}>Open {selected.name}</button>}
                    {selected && access?.desktop && !state.workspaceId && !entry.intent && (
                      <button onClick={() => switchTo(selected.id)}>Open {selected.name}</button>
                    )}
                    {!entry.intent &&
                      selected &&
                      state.workspaceId === selected.id &&
                      !!state.projects.length &&
                      access?.desktop && (
                        <OrganizationAccess
                          key={selected.id + ':' + state.accountId}
                          state={state}
                          org={selected}
                          run={run}
                          security={
                            entry.security
                              ? () => {
                                  close()
                                  entry.security?.()
                                }
                              : undefined
                          }
                          configure={
                            entry.configure
                              ? () => {
                                  close()
                                  entry.configure?.()
                                }
                              : undefined
                          }
                          switchAccount={
                            entry.switchAccount
                              ? async (p, a) => {
                                  working('switchAccount')
                                  warn('')
                                  try {
                                    await entry.switchAccount?.(p, a)
                                  } catch (e) {
                                    warn(message(e))
                                  } finally {
                                    working('')
                                  }
                                }
                              : undefined
                          }
                          wizard={entry.wizard}
                          close={close}
                          refresh={refresh}
                        />
                      )}
                  </>
                )}
                {page === 'devices' && (
                  <section>
                    {view.devices.map((d) => (
                      <div key={d.id} className="orgItem">
                        <Monitor />
                        <div>
                          <strong>
                            {d.name} {d.current ? '· This computer' : ''}
                          </strong>
                          <p>Expires {new Date(d.expires).toLocaleString()}</p>
                        </div>
                        <button onClick={() => (d.current ? go('signOut') : go('revoke', d))}>
                          {d.current ? 'Sign out' : 'Disconnect'}
                        </button>
                      </div>
                    ))}
                    {!view.devices.length && <p>No connected devices.</p>}
                  </section>
                )}
                {(page === 'invite' || page === 'create') && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (page === 'invite' && invitation) void run({ type: 'accept', id: invitation })
                      if (page === 'create' && input.trim())
                        void run({ type: 'create', name: input.trim() })
                    }}
                  >
                    {page === 'create' && (
                      <p>Start a 30-day trial for your team. You’ll be the owner.</p>
                    )}
                    <label>
                      {page === 'create' ? 'Organization name' : 'Invitation link'}
                      <input
                        data-first
                        value={input}
                        onChange={(e) => edit(e.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        required
                        maxLength={page === 'create' ? 60 : 160}
                        type={page === 'create' ? 'text' : 'password'}
                        placeholder={
                          page === 'create' ? 'Acme Support' : 'Paste the link from your email'
                        }
                      />
                    </label>
                    {!lock && <p>This desktop will require your Google account to reopen.</p>}
                    {page === 'invite' && input && !invitation && (
                      <p>Paste the full b3.inbox invitation link.</p>
                    )}
                    <button
                      type="submit"
                      className="primary"
                      disabled={page === 'create' ? !input.trim() : !invitation}
                    >
                      {page === 'create' ? 'Create organization' : 'Accept invitation'}
                    </button>
                  </form>
                )}
                {(page === 'signOut' || page === 'revoke' || page === 'switch') && (
                  <section>
                    <p>
                      {page === 'revoke'
                        ? 'End the session on ' +
                          target?.name +
                          '? Local files on that device will remain.'
                        : (page === 'switch' ? 'Switch to ' + target?.name + '? ' : '') +
                          (organizationSync ? disconnectMessage : '')}
                      {page === 'signOut' &&
                        lock &&
                        ' You’ll need the same Google account to reopen this desktop.'}
                    </p>
                    <div className="orgActions">
                      <button onClick={() => go(page === 'revoke' ? 'devices' : 'home')}>Cancel</button>
                      <button
                        className="primary"
                        onClick={() =>
                          run(page === 'signOut' ? { type: 'signOut' } : { type: page, id: target!.id })
                        }
                      >
                        {page === 'signOut'
                          ? 'Sign out'
                          : page === 'revoke'
                            ? 'Disconnect device'
                            : 'Switch organization'}
                      </button>
                    </div>
                  </section>
                )}
              </fieldset>
            )}
          </div>
          {active && page === 'home' && (
            <footer>
              {!entry.intent && (
                <button className="link" disabled={!!busy} onClick={() => go('devices')}>
                  <Laptop />
                  Devices
                </button>
              )}
              <button className="link" disabled={!!busy} onClick={() => go('signOut')}>
                <LogOut />
                Sign out
              </button>
              <button className="right" disabled={!!busy} onClick={close}>
                {entry.intent ? 'Back to setup' : 'Done'}
              </button>
            </footer>
          )}
        </dialog>
      )}
    </Context.Provider>
  )
}
