import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Download,
  Hash,
  LockKeyhole,
  MessageCircle,
  Paperclip,
  Phone,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Ticket,
  X,
} from 'lucide-react'
import type { ChatInput, ChatMessage, ChatState } from '../team/chatTypes'
import { OrganizationButton, useOrganization } from './Organization'
import { Bub } from './Bub'
import { Calls } from './Calls'
import {
  addressed,
  encodeSignal,
  signalRoom,
  general,
  invitation,
  keyFor,
  organize,
  title,
  type Person,
  type Room,
} from './chatRooms'
import './teamChat.css'

type Props = {
  onCall: (value: boolean) => void
  security: () => void
  workspaceId?: string
  accountId: string
  ticket?: { id: string; subject: string }
  close: () => void
}
type Request = (op: ChatInput) => Promise<ChatState>
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
const describe = (e: unknown) =>
  e instanceof Error
    ? e.message.replace(/^Error invoking remote method .*?: Error: /, '')
    : 'Could not update team chat.'
const person = (p: Person) => p.name || p.id
const transport: Record<string, string> = {
  cloud: 'b3.inbox.cloud',
  mesh: 'Direct peers',
  node: 'Company server',
  peer: 'Team host',
}
const mark = (r: Room) => (r.room.startsWith('ticket-') ? Ticket : r.members.length ? LockKeyhole : Hash)
const none: ChatMessage[] = []

export function TeamChat(props: Props) {
  const org = useOrganization()
  return (
    <ChatPage
      key={JSON.stringify([props.accountId, props.workspaceId, org.selected?.id, org.email])}
      {...props}
    />
  )
}
function ChatPage({ workspaceId, accountId, ticket, close, security, onCall }: Props) {
  const org = useOrganization()
  const [state, set] = useState<ChatState>()
  const [error, warn] = useState('')
  const [settings, configure] = useState(false)
  const [active, calling] = useState(false)
  const seq = useRef(0),
    accepted = useRef(0),
    again = useRef(false),
    polling = useRef(false)
  const request = useCallback<Request>(
    async (op) => {
      const order = ++seq.current
      const next = await window.inbox.teamChat(accountId, op)
      if (order > accepted.current) {
        accepted.current = order
        set(next)
        warn('')
      }
      return next
    },
    [accountId],
  )
  const poll = useCallback(async () => {
    if (polling.current) {
      again.current = true
      return
    }
    polling.current = true
    try {
      do {
        again.current = false
        await request({ op: 'poll' })
      } while (again.current)
    } catch (e) {
      set(undefined)
      warn(describe(e))
    } finally {
      polling.current = false
    }
  }, [request])
  useEffect(() => {
    void poll()
  }, [poll])
  useEffect(() => {
    if (!state?.enabled && !error && (!state?.error || state.mode === 'offline')) return
    let stopped = false,
      timer: ReturnType<typeof setTimeout>
    const update = async () => {
      clearTimeout(timer)
      await poll()
      if (!stopped) schedule()
    }
    function schedule() {
      clearTimeout(timer)
      timer = setTimeout(
        update,
        error || state?.error
          ? 10000
          : state?.live && !active
            ? 20000
            : document.hidden && !active
              ? 10000
              : active
                ? 750
                : 1500,
      )
    }
    schedule()
    const unsubscribe = window.inbox.onTeamWake(update)
    document.addEventListener('visibilitychange', update)
    window.addEventListener('online', update)
    return () => {
      stopped = true
      unsubscribe()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('online', update)
    }
  }, [state?.enabled, state?.error, error, poll, active, state?.live])
  useEffect(() => {
    onCall(active)
    return () => onCall(false)
  }, [active, onCall])
  const offline = state?.mode === 'offline'
  const setup = !!state && !offline && settings
  const [picked, pick] = useState<Room>()
  const [starting, start] = useState(false)
  const selected = org.selected
  const begin = async () => {
    if (!state || starting) return
    start(true)
    try {
      await request({
        op: 'settings',
        enabled: true,
        calls: false,
        relay: false,
        retention: state.retention,
      })
    } catch (e) {
      warn(describe(e))
    } finally {
      start(false)
    }
  }
  return (
    <main aria-label="Team chat" className="workspacePage teamChat">
      <header>
        <Bub pose={setup ? 'gear' : 'coffee'} />
        <h2>Team chat</h2>
        {state && !offline && (
          <span className="tcTag truncate">
            <ShieldCheck />
            {transport[state.mode] ?? state.mode} · {state.department}
          </span>
        )}
        {state?.live && <span className="tcTag">Live</span>}
        {state?.enabled && (
          <button
            className="icon"
            title={active ? 'Leave the call to change settings' : 'Chat settings'}
            aria-label="Chat settings"
            aria-pressed={settings}
            disabled={active}
            onClick={() => configure(!settings)}
          >
            <Settings2 />
          </button>
        )}
        <button className="icon" aria-label="Close team chat" onClick={close}>
          <X />
        </button>
      </header>
      {(error || (!offline && state?.error)) && (
        <div className="tcWarning line" role="alert">
          {error || (!offline && state?.error)}
          {!selected && <OrganizationButton security={security} />}
          <button className="right" onClick={poll}>
            Retry
          </button>
        </div>
      )}
      {!state && !error && (
        <div className="empty" role="status">
          Connecting to your team…
        </div>
      )}
      {offline && !selected && (
        <div className="tcEmpty">
          <Bub pose="plug" />
          <h2>Connect your team</h2>
          {org.signedIn ? (
            <p>Choose your organization in the top left.</p>
          ) : (
            <OrganizationButton security={security} />
          )}
          <button className="link" onClick={security}>
            Connect a private team server
          </button>
        </div>
      )}
      {state && !state.enabled && (!offline || selected) && (
        <Directory
          state={state}
          org={offline ? selected : undefined}
          email={org.email}
          personal={!workspaceId}
          busy={starting || org.busy}
          pick={pick}
          connect={
            offline
              ? () => {
                  if (!workspaceId && selected) void org.switchTo(selected.id)
                  else org.open({})
                }
              : begin
          }
        />
      )}
      {setup && <Settings state={state} request={request} cancel={() => configure(false)} />}
      {!error && state?.enabled && !offline && !setup && (
        <Conversations
          key={JSON.stringify([state.me, state.mode, state.department, state.channels])}
          state={state}
          colleagues={
            state.organization && workspaceId === selected?.id ? selected?.colleagues : undefined
          }
          initial={picked}
          ticket={ticket}
          request={request}
          active={active}
          calling={calling}
        />
      )}
    </main>
  )
}

function Directory({
  state: s,
  org,
  email,
  personal,
  connect,
  busy,
  pick,
}: {
  state: ChatState
  org?: ReturnType<typeof useOrganization>['selected']
  email?: string
  personal: boolean
  connect: () => void
  busy: boolean
  pick: (room?: Room) => void
}) {
  const [query, filter] = useState('')
  const [selected, select] = useState('')
  const channels = org ? (org.groups ?? []) : ['general', ...(s.channels ?? []).map((c) => c.room)]
  const members = org
    ? (org.colleagues ?? []).map((name) => ({ id: name, name }))
    : s.peers.filter((p) => p.id !== s.me)
  const matches = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase())
  const rows = [
    ...channels.map((name) => ({
      key: '#' + name,
      label: '#' + name,
      room: name === 'general' ? general : s.channels?.find((c) => c.room === name),
    })),
    ...members.map((m) => ({
      key: '@' + m.id,
      label: m.name,
      room: org ? undefined : { room: 'direct', members: [s.me, m.id].sort() },
    })),
  ]
  const current = rows.find((r) => r.key === selected)
  const render = (key: string, name: string, channel: boolean) => (
    <button
      key={key}
      className="nav"
      title={name}
      aria-current={key === selected ? 'page' : undefined}
      onClick={() => {
        select(key)
        pick(rows.find((r) => r.key === key)?.room)
      }}
    >
      {channel ? <Hash /> : <Avatar name={name} id={key} />}
      <span className="truncate">{name}</span>
    </button>
  )
  return (
    <div className="tcSurface">
      <nav className="tcRail" aria-label="Team directory">
        <div className="tcFind">
          <Search />
          <input
            type="search"
            aria-label="Find members or channels"
            placeholder="Find members or channels"
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
        </div>
        <div className="tcRailList">
          <h4>Channels</h4>
          {channels.filter(matches).map((name) => render('#' + name, name, true))}
          {!channels.length && <p>No channels assigned</p>}
          <h4>Members</h4>
          {members.filter((m) => matches(m.name)).map((m) => render('@' + m.id, m.name, false))}
          {!members.length && (
            <p>{org && !org.colleagues ? 'Directory unavailable' : 'No other members yet'}</p>
          )}
          {query && !rows.some((r) => matches(r.label)) && <p>No matches</p>}
        </div>
        {org && email && (
          <div className="tcSelf line">
            <Avatar name={email} id={email} />
            <b className="truncate">{email}</b>
            <small>You</small>
          </div>
        )}
      </nav>
      <section className="tcEmpty">
        <Bub pose="coffee" />
        <h2 style={{ overflowWrap: 'anywhere', maxWidth: '100%' }}>
          {current?.label ?? org?.name ?? s.department}
        </h2>
        <p>
          {org
            ? personal
              ? 'Open the organization workspace to chat. Your personal tickets stay private.'
              : 'Your organization manages chat access. Contact your administrator.'
            : s.organization
              ? 'Chat is paused on this device.'
              : 'Turning on chat shares your online status with this department. Calls stay off.'}
        </p>
        {(!org || personal) && (
          <button className="primary" disabled={busy} onClick={connect}>
            {org ? 'Open ' + org.name : 'Turn on chat'}
          </button>
        )}
      </section>
    </div>
  )
}

function Settings({
  state: s,
  request,
  cancel,
}: {
  state: ChatState
  request: Request
  cancel: () => void
}) {
  const [enabled, enable] = useState(true)
  const [calls, allow] = useState(s.calls)
  const [relay, route] = useState(!!s.relay)
  const [days, keep] = useState(String(Math.min(s.retention || 30, s.maxRetention ?? 90)))
  const [error, warn] = useState('')
  const [busy, working] = useState(false)
  return (
    <div className="tcSettings">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          working(true)
          try {
            await request({
              op: 'settings',
              enabled,
              calls: enabled && calls && !s.blockedCalls,
              relay:
                !s.blockedRelay && !s.blockedCalls && s.mode === 'cloud' && enabled && calls && relay,
              retention: Number(days),
            })
            cancel()
          } catch (e) {
            warn(describe(e))
          } finally {
            working(false)
          }
        }}
      >
        <Bub pose="lock" />
        <h2>{s.enabled ? 'Chat settings' : 'Turn on team chat'}</h2>
        <p>
          {s.organization
            ? 'Messages stay separate from customer replies.'
            : 'Chat with your department. Messages stay separate from customer replies.'}
        </p>
        <label>
          <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
          {s.organization ? 'Enable team chat' : 'Enable team chat and share presence'}
        </label>
        <label>
          <input
            type="checkbox"
            checked={calls && !s.blockedCalls}
            disabled={!enabled || s.blockedCalls}
            onChange={(e) => allow(e.target.checked)}
          />
          Allow voice, video and screen sharing
        </label>
        {s.blockedCalls && <p>Your organization has disabled calls.</p>}
        {enabled && calls && !s.blockedCalls && (
          <p>
            Direct calls may expose your IP address to other participants. Only join calls with people
            you trust.
          </p>
        )}
        {s.mode === 'cloud' && !s.blockedRelay && !s.blockedCalls && enabled && calls && (
          <label>
            <input type="checkbox" checked={relay} onChange={(e) => route(e.target.checked)} />
            Use managed relay when needed (may incur fees)
          </label>
        )}
        <label>
          Keep messages for{' '}
          <input
            aria-label="Retention in days"
            type="number"
            value={days}
            min={1}
            max={s.maxRetention ?? 90}
            required
            onChange={(e) => keep(e.target.value)}
          />{' '}
          days
        </label>
        {!enabled && <p role="alert">Turning off chat clears local chat history on this device.</p>}
        <p>Shorter retention can remove older messages. Teammates may keep their own copies.</p>
        {error && <p role="alert">{error}</p>}
        <div className="line">
          {s.enabled && (
            <button type="button" disabled={busy} onClick={cancel}>
              Cancel
            </button>
          )}
          <button disabled={busy} className="primary right">
            {s.enabled ? 'Save settings' : 'Open chat'}
          </button>
        </div>
      </form>
    </div>
  )
}
function Avatar({ name, id, online }: { name: string; id: string; online?: boolean }) {
  const shade = Array.from(id).reduce((a, c) => a + c.charCodeAt(0), 0) % 5
  return (
    <span aria-hidden="true" className={'tcAvatar tcShade' + shade}>
      {name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((s) => Array.from(s)[0])
        .join('')
        .toUpperCase()}
      {online !== undefined && <i className={online ? 'online' : ''} />}
    </span>
  )
}

function NewRoom({
  peers,
  me,
  open,
  cancel,
}: {
  peers: Person[]
  me: string
  open: (room: Room) => void
  cancel: () => void
}) {
  const [name, rename] = useState('')
  const [group, restrict] = useState(false)
  const [ids, pick] = useState<string[]>([])
  const [error, warn] = useState('')
  const [filter, search] = useState('')
  return (
    <form
      className="tcCreate"
      onSubmit={(e) => {
        e.preventDefault()
        const room = name.trim().toLowerCase().replace(/\s+/g, '-')
        if (!/^[a-z0-9][a-z0-9._-]{0,59}$/.test(room) || room === 'direct' || room.startsWith('ticket-'))
          return warn('Choose another name. Use letters, numbers, periods, underscores and dashes.')
        if (group && !ids.length) return warn('Choose at least one teammate.')
        open({ room, members: group ? [me, ...ids].sort() : [] })
      }}
    >
      <div className="line">
        <h2>New conversation</h2>
        <button
          className="icon right"
          type="button"
          onClick={cancel}
          aria-label="Cancel new conversation"
        >
          <X />
        </button>
      </div>
      <div className="line">
        <button type="button" aria-pressed={!group} onClick={() => restrict(false)}>
          <Hash />
          Channel
        </button>
        <button type="button" aria-pressed={group} onClick={() => restrict(true)}>
          <LockKeyhole />
          Private group
        </button>
      </div>
      <input
        aria-label="Conversation name"
        placeholder="e.g. product-feedback"
        required
        maxLength={60}
        value={name}
        onChange={(e) => rename(e.target.value)}
      />
      {group ? (
        <>
          <p>Only you and the selected people can read this group.</p>
          <input
            type="search"
            aria-label="Find teammates"
            placeholder="Find teammates"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <div className="tcPick">
            {peers
              .filter((p) => person(p).toLowerCase().includes(filter.toLowerCase()))
              .map((p) => (
                <label key={p.id}>
                  <input
                    type="checkbox"
                    disabled={ids.length >= 63 && !ids.includes(p.id)}
                    checked={ids.includes(p.id)}
                    onChange={(e) =>
                      pick(e.target.checked ? [...ids, p.id] : ids.filter((i) => i !== p.id))
                    }
                  />
                  {person(p)} <small>{p.id}</small>
                </label>
              ))}
          </div>
        </>
      ) : (
        <p>Everyone in this department can read this channel.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={group && !ids.length}>
        Open conversation
      </button>
      <p>Others will see it after you post your first message.</p>
    </form>
  )
}
type Draft = Pick<ChatMessage, 'text' | 'attachment'>
type Listen = (from: string, payload: string) => void
function Conversations({
  colleagues,
  state: s,
  initial,
  request,
  ticket,
  active,
  calling,
}: {
  colleagues?: string[]
  state: ChatState
  initial?: Room
  request: Request
  ticket?: Props['ticket']
  active: boolean
  calling: (active: boolean) => void
}) {
  const context = useMemo(
    () => (ticket && ticket.id.length <= 160 ? { room: 'ticket-' + ticket.id, members: [] } : undefined),
    [ticket?.id],
  )
  const [created, add] = useState<Room[]>([])
  const [room, choose] = useState<Room>(initial ?? context ?? general)
  const [thread, reply] = useState('')
  const [query, filter] = useState('')
  const [creating, create] = useState(false)
  const [drafts, edit] = useState<Record<string, Draft>>({})
  const [sending, sendBusy] = useState(false)
  const [error, warn] = useState('')
  const [result, display] = useState('')
  const [requestedInsight, inspect] = useState(false)
  const insight = !s.blockedExport && requestedInsight
  const [selected, select] = useState<string[]>([])
  const [limit, expand] = useState(80)
  const log = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  const file = useRef<HTMLInputElement>(null)
  const started = useRef(Date.now())
  const seen = useRef(new Set<string>())
  const signals = useRef(new Set<Listen>())
  const subscribe = useCallback((cb: Listen) => {
    signals.current.add(cb)
    return () => {
      signals.current.delete(cb)
    }
  }, [])
  const sendSignal = useCallback(
    async (target: string, signal: string) => {
      await request({
        op: 'send',
        room: room.room,
        members: [s.me, target].sort(),
        text: '',
        target,
        signal: encodeSignal(signal, room),
      })
    },
    [s.me, room, request],
  )
  const { rooms, people, timeline } = useMemo(() => organize(s, created, context), [s, created, context])
  const peers = [...people.values()]
    .filter((p) => p.id !== s.me)
    .sort((a, b) => Number(b.online) - Number(a.online) || person(a).localeCompare(person(b)))
  const waiting = (colleagues ?? []).filter(
    (name) =>
      !peers.some((p) => p.name === name) && name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const participants = peers.filter((p) => !room.members.length || room.members.includes(p.id))
  const roomKey = keyFor(room)
  const who = (id: string) => (id === s.me ? 'You' : people.get(id)?.name || id)
  const name = (r: Room) => title(r, people, s.me)
  const filtered = [...rooms.values()].filter((r) =>
    name(r).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const rows = timeline.get(roomKey) ?? none
  const contextTicket = room.room.startsWith('ticket-') ? room.room.slice(7) : undefined
  const byId = new Map(rows.map((m) => [m.id, m]))
  const replies = new Map<string, number>()
  for (const m of rows) if (m.parent) replies.set(m.parent, (replies.get(m.parent) ?? 0) + 1)
  const parent = byId.get(thread)
  const feed = thread
    ? rows.filter((m) => m.id === thread || m.parent === thread)
    : rows.filter((m) => !m.parent || !byId.has(m.parent))
  const draftKey = JSON.stringify([roomKey, thread])
  const draft = drafts[draftKey] ?? { text: '' }
  function update(change: Partial<Draft>) {
    edit((current) => ({
      ...current,
      [draftKey]: { ...(current[draftKey] ?? { text: '' }), ...change },
    }))
  }
  const canSend =
    (!s.organization || participants.length > 0) &&
    !sending &&
    (!!draft.text.trim() || !!draft.attachment) &&
    (!thread || !!parent)
  function reset() {
    warn('')
    display('')
    inspect(false)
    select([])
    expand(80)
    stick.current = true
  }
  function open(next: Room) {
    if (active || sending) return
    if (!rooms.has(keyFor(next))) add((prev) => [...prev, next])
    choose(next)
    create(false)
    reply('')
    filter('')
    reset()
  }
  function viewThread(id: string) {
    reset()
    reply(id)
  }
  const Icon = mark(room)
  const recipient = room.room === 'direct' ? participants[0] : undefined
  const unread = new Map<string, number>()
  for (const [k, msgs] of timeline) {
    for (const msg of msgs) {
      if (msg.at <= started.current || msg.from === s.me || seen.current.has(msg.id)) continue
      if (k !== roomKey || creating) unread.set(k, (unread.get(k) ?? 0) + 1)
    }
  }
  const invites = s.calls
    ? s.messages.filter(
        (m) => m.signal && m.target === s.me && !seen.current.has(m.id) && invitation(m, Date.now()),
      )
    : []
  const incoming = invites.find((m) => signalRoom(m, s.me, peers) && !addressed(m, room, s.me, peers))
  const invited =
    incoming && peers.some((p) => p.id === incoming.from) ? signalRoom(incoming, s.me, peers) : undefined
  useEffect(() => {
    if (!creating) for (const m of rows) seen.current.add(m.id)
    const stillHere = new Set<string>()
    for (const m of s.messages) {
      stillHere.add(m.id)
      if (
        !s.calls ||
        s.blockedCalls ||
        s.error ||
        creating ||
        !signals.current.size ||
        seen.current.has(m.id) ||
        !addressed(m, room, s.me, s.peers)
      )
        continue
      seen.current.add(m.id)
      const { audience, ...body } = JSON.parse(m.signal!)
      for (const listener of signals.current) listener(m.from, JSON.stringify(body))
    }
    for (const id of seen.current) if (!stillHere.has(id)) seen.current.delete(id)
  }, [s, room, creating, rows])
  useLayoutEffect(() => {
    if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [draftKey, feed.at(-1)?.id, creating])
  async function send() {
    if (!canSend || (draft.attachment && s.blockedExport)) return
    sendBusy(true)
    warn('')
    try {
      await request({
        op: 'send',
        ...room,
        text: draft.text.trim(),
        ...(thread ? { parent: thread } : {}),
        ...(contextTicket ? { ticket: contextTicket } : {}),
        ...(draft.attachment ? { attachment: draft.attachment } : {}),
      })
      update({ text: '', attachment: undefined })
      stick.current = true
      requestAnimationFrame(() => {
        if (log.current) log.current.scrollTop = log.current.scrollHeight
        composer.current?.focus()
      })
    } catch (e) {
      warn(describe(e))
    } finally {
      sendBusy(false)
    }
  }
  async function attach(f: File) {
    warn('')
    if (f.name.length > 180) {
      warn('Choose a filename with at most 180 characters.')
      return
    }
    if (s.blockedExport) return
    if (!f.size || f.size > 12288) {
      warn('Choose a nonempty file of at most 12 KB.')
      return
    }
    try {
      const bytes = new Uint8Array(await f.arrayBuffer())
      update({ attachment: { name: f.name, data: btoa(String.fromCharCode(...bytes)) } })
    } catch {
      warn('Could not read the file.')
    }
  }
  async function review(op: 'summary' | 'knowledge') {
    const ids = feed.filter((m) => selected.includes(m.id)).map((m) => m.id)
    if (s.blockedExport || !ids.length || ids.length > 30 || sending) return
    sendBusy(true)
    warn('')
    try {
      const response = await request({ op, ids })
      display(response.result || '')
    } catch (e) {
      warn(describe(e))
    } finally {
      sendBusy(false)
    }
  }
  function link(r: Room) {
    const k = keyFor(r)
    const p = r.room === 'direct' ? people.get(r.members.find((id) => id !== s.me) ?? '') : undefined
    const Glyph = mark(r)
    return (
      <button
        key={k}
        className="nav"
        disabled={sending || active}
        aria-current={k === roomKey && !creating ? 'page' : undefined}
        title={p && !s.organization ? p.id + ' · ' + (p.online ? 'Online' : 'Offline') : name(r)}
        onClick={() => open(r)}
      >
        {p ? (
          <Avatar name={person(p)} id={p.id} online={s.organization ? undefined : p.online} />
        ) : (
          <Glyph />
        )}
        <span className="truncate">{name(r)}</span>
        {unread.has(k) && <span className="count right">{unread.get(k)}</span>}
      </button>
    )
  }
  const channels = filtered.filter((r) => r.room !== 'direct')
  const dms = filtered
    .filter((r) => r.room === 'direct')
    .sort((a, b) => {
      const latest = (r: Room) => timeline.get(keyFor(r))?.at(-1)?.at ?? 0
      return latest(b) - latest(a)
    })
  return (
    <div className="tcSurface">
      <nav className="tcRail" aria-label="Team conversations">
        <div className="tcFind">
          <Search />
          <input
            placeholder="Find a conversation"
            type="search"
            aria-label="Filter conversations"
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
        </div>
        <div className="tcRailList">
          <div className="line">
            <h4>Channels</h4>
            {s.channels ? (
              <LockKeyhole
                size={14}
                className="right"
                aria-label="Channels managed by your administrator"
              />
            ) : (
              <button
                className="icon right"
                aria-label="New conversation"
                title="New channel or private group"
                disabled={active || sending}
                onClick={() => create(true)}
              >
                <Plus />
              </button>
            )}
          </div>
          {channels.map(link)}
          <h4>Direct messages · {peers.length}</h4>
          {dms.map(link)}
          {waiting.map((name) => (
            <div key={name} className="tcWaiting">
              <span className="truncate" title={name}>
                {name}
              </span>
              <small>Not connected</small>
            </div>
          ))}
          {!waiting.length &&
            (!filtered.length ? (
              <p>No matches</p>
            ) : (
              !peers.length && <p>No other devices connected yet.</p>
            ))}
        </div>
        <div className="tcSelf line">
          <Avatar name={people.get(s.me)?.name || 'You'} id={s.me} online={!s.error} />
          <b className="truncate">{people.get(s.me)?.name || 'You'}</b>
          <small>{s.organization ? 'You' : peers.filter((p) => p.online).length + ' online'}</small>
        </div>
      </nav>
      {creating ? (
        <NewRoom peers={peers} me={s.me} open={open} cancel={() => create(false)} />
      ) : (
        <section className="tcRoom">
          {incoming && invited && !active && (
            <button className="tcIncoming" disabled={sending} onClick={() => open(invited)}>
              <Phone />
              Call from {who(incoming.from)} · Open {name(invited)}
              <ChevronRight />
            </button>
          )}
          <div className="tcHeading line">
            <Icon />
            <div className="tcTitle">
              <strong className="truncate">{name(room)}</strong>
              <small className="truncate" title={room.members.map(who).join(', ')}>
                {room.members.length
                  ? s.organization
                    ? 'Encrypted direct message'
                    : recipient
                      ? recipient.online
                        ? 'Online'
                        : 'Offline'
                      : room.members.map(who).join(', ')
                  : s.organization
                    ? 'Organization · Encrypted'
                    : 'Everyone in this department'}
                {contextTicket === ticket?.id && ticket ? ' · ' + ticket.subject : ''}
              </small>
            </div>
            {!s.blockedExport && feed.some((m) => m.text) && (
              <button
                className="right"
                disabled={sending}
                aria-pressed={insight}
                title="Select messages to summarize or turn into knowledge"
                onClick={() => {
                  display('')
                  select([])
                  inspect(!insight)
                }}
              >
                <Sparkles />
                Insights
              </button>
            )}
          </div>
          <Calls
            key={roomKey}
            me={s.me}
            room={room.room}
            canHostControl={s.canHostControl}
            groupCalls={s.groupCalls}
            retention={s.retention}
            upcoming={rows.flatMap(m=>m.from===s.me&&m.meeting&&m.meeting.at>=Date.now()-3600000&&m.meeting.guests.every(id=>participants.some(p=>p.id===id))?[m.meeting]:[]).sort((a,b)=>a.at-b.at)[0]}
            schedule={async meeting=>{
              await request({op:'send',...room,meeting,text:(meeting.video?'Video':'Voice')+' meeting · '+new Date(meeting.at).toISOString()})
              stick.current=true
            }}
            peers={participants}
            send={sendSignal}
            subscribe={subscribe}
            iceServers={s.iceServers}
            getIceServers={async () => (await request({ op: 'ice' })).iceServers}
            enabled={s.calls && !s.blockedCalls && !s.error}
            onActiveChange={calling}
          />
          {thread && (
            <button className="tcThread" disabled={sending} onClick={() => viewThread('')}>
              <ArrowLeft />
              Back to conversation <small>Thread</small>
            </button>
          )}
          <div
            ref={log}
            className="tcLog"
            role="log"
            aria-label="Team messages"
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
            }}
          >
            {!feed.length && (
              <div className="tcEmpty">
                <Bub pose={contextTicket ? 'letters' : 'wave'} />
                <h2>{contextTicket ? 'Discuss this ticket' : 'Start a conversation'}</h2>
                <p>
                  {contextTicket
                    ? 'The department sees the ticket ID and your message. Customer text stays in the inbox.'
                    : room.members.length
                      ? 'Only the selected participants are included.'
                      : s.organization
                        ? peers.length
                          ? 'Messages go to the devices currently connected to your organization.'
                          : 'Your teammates will appear here when they sign in.'
                        : 'Messages here are visible to the department.'}
                </p>
              </div>
            )}
            {feed.length > limit && (
              <button className="link" onClick={() => expand((n) => n + 80)}>
                Show earlier messages
              </button>
            )}
            {feed.slice(-limit).map((m, i, items) => {
              const before = items[i - 1]
              const newDay =
                !before || new Date(before.at).toDateString() !== new Date(m.at).toDateString()
              const count = replies.get(m.id)
              return (
                <div key={m.id}>
                  {newDay && <div className="tcDate">{day.format(m.at)}</div>}
                  <div className={'tcMessage' + (selected.includes(m.id) ? ' tcPicked' : '')}>
                    {insight && !!m.text ? (
                      <input
                        type="checkbox"
                        disabled={sending || (selected.length >= 30 && !selected.includes(m.id))}
                        aria-label={'Select message from ' + who(m.from)}
                        checked={selected.includes(m.id)}
                        onChange={(e) => {
                          display('')
                          select(
                            e.target.checked
                              ? [...selected, m.id]
                              : selected.filter((id) => id !== m.id),
                          )
                        }}
                      />
                    ) : (
                      <Avatar name={who(m.from)} id={m.from} />
                    )}
                    <div className="tcText">
                      <div className="line">
                        <b title={m.from} className="truncate">
                          {who(m.from)}
                        </b>
                        <time title={new Date(m.at).toLocaleString()}>{clock.format(m.at)}</time>
                      </div>
                      {m.meeting?<div className="meetingCard">
                      <strong>{m.meeting.video?'Video':'Voice'} meeting</strong>
                      <time dateTime={new Date(m.meeting.at).toISOString()}>{new Date(m.meeting.at).toLocaleString(undefined,{dateStyle:'full',timeStyle:'short'})}</time>
                      <span>{[m.from,...m.meeting.guests].map(id=>people.has(id)||id===s.me?who(id):'Former member').join(', ')}</span>
                      </div>:m.text && <p dir="auto">{m.text}</p>}
                      {m.attachment && s.blockedExport && <small>Attachment restricted</small>}
                      {m.attachment && !s.blockedExport && (
                        <button
                          className="tcFile"
                          title="Save attachment"
                          onClick={(e) => {
                            if (e.isTrusted)
                              void request({ op: 'download', id: m.id }).catch((e) => warn(describe(e)))
                          }}
                        >
                          <Download />
                          <span className="truncate">{m.attachment.name}</span>
                        </button>
                      )}
                      {!thread && count && (
                        <button className="link" disabled={sending} onClick={() => viewThread(m.id)}>
                          <MessageCircle />
                          {count} {count === 1 ? 'reply' : 'replies'}
                        </button>
                      )}
                    </div>
                    {!thread && !insight && !m.parent && (
                      <button
                        className="icon tcReply"
                        disabled={sending}
                        aria-label="Reply in thread"
                        title="Reply in thread"
                        onClick={() => {
                          viewThread(m.id)
                          composer.current?.focus()
                        }}
                      >
                        <MessageCircle />
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          {error && (
            <div role="alert" className="tcWarning line">
              {error}
              <button className="icon right" onClick={() => warn('')} aria-label="Dismiss error">
                <X />
              </button>
            </div>
          )}
          {insight ? (
            <div className="tcInsight">
              <div className="line">
                <strong>
                  {selected.length ? selected.length + ' / 30 selected' : 'Select messages'}
                </strong>
                <button
                  className="right"
                  disabled={!selected.length || sending}
                  onClick={(e) => {
                    if (e.isTrusted) void review('summary')
                  }}
                >
                  <Sparkles />
                  Summarize
                </button>
                <button
                  disabled={!selected.length || sending}
                  onClick={(e) => {
                    if (e.isTrusted) void review('knowledge')
                  }}
                >
                  <BookOpen />
                  Draft guide
                </button>
              </div>
              {result ? (
                <>
                  <textarea
                    aria-label="Review generated text"
                    readOnly
                    value={result}
                    rows={5}
                    onFocus={(e) => e.target.select()}
                  />
                  <p>Review and copy the text into Knowledge. Nothing is published automatically.</p>
                </>
              ) : (
                <p>The selected text goes to your configured AI provider after confirmation.</p>
              )}
            </div>
          ) : (
            <form
              className="tcComposer"
              onSubmit={(e) => {
                e.preventDefault()
                void send()
              }}
            >
              <textarea
                ref={composer}
                key={draftKey}
                aria-label="Team message"
                maxLength={4000}
                rows={2}
                placeholder={thread ? 'Reply in thread…' : 'Message ' + name(room) + '…'}
                disabled={sending || (!!thread && !parent)}
                value={draft.text}
                onChange={(e) => update({ text: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <div className="line">
                {!s.blockedExport && (
                  <>
                    {' '}
                    <input
                      hidden
                      ref={file}
                      type="file"
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        if (f) void attach(f)
                        e.target.value = ''
                      }}
                    />
                    <button
                      className="icon"
                      aria-label="Attach file"
                      type="button"
                      disabled={sending}
                      title="Attach file up to 12 KB"
                      onClick={() => file.current?.click()}
                    >
                      <Paperclip />
                    </button>
                  </>
                )}
                {draft.attachment ? (
                  <button
                    className="tcFile"
                    type="button"
                    disabled={sending}
                    onClick={() => update({ attachment: undefined })}
                    title="Remove attachment"
                  >
                    <span className="truncate">{draft.attachment.name}</span>
                    <X />
                  </button>
                ) : (
                  <small>
                    {draft.text.length > 3500
                      ? draft.text.length + ' / 4000'
                      : 'Shift + Enter for a new line'}
                  </small>
                )}
                <button
                  type="submit"
                  className="primary right"
                  disabled={!canSend || !!(draft.attachment && s.blockedExport)}
                  aria-label="Send to team"
                >
                  <Send />
                  {thread ? 'Reply' : 'Send'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  )
}
