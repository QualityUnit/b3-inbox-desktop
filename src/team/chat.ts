import { paidEvent } from './paidEvent'
import { OrganizationChannel, OrganizationChat } from './organizationChat'
import { controlHost } from '../core/controlHost'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { decodeProtectedHeader } from 'jose'
import { z } from 'zod'
import type { ChatInput, ChatMessage, ChatState } from './chatTypes'
import { seal, open, encryptRoom, decryptRoom } from '../security'
import { page, publication } from './chatTransport'
import type { Team } from './client'
import type { Channel } from './channel'
const id = z.string().uuid()
const member = z.string().regex(/^[\w-]{43}$/)
const label = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[^\x00-\x1f]+$/)
const send = z.strictObject({
  op: z.literal('send'),
  room: label,
  members: z.array(member).max(64),
  text: z.string().max(4000),
  ticket: label.optional(),
  parent: id.optional(),
  attachment: z
    .strictObject({
      name: label,
      data: z
        .string()
        .max(16384)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    })
    .optional(),
  target: member.optional(),
  meeting: z
    .strictObject({
      at: z.number().int().positive(),
      guests: z
        .array(member)
        .min(1)
        .max(5)
        .refine((ids) => new Set(ids).size === ids.length),
      video: z.boolean(),
    })
    .optional(),
  signal: z.string().min(1).max(60000).optional(),
})
const settings = z.strictObject({
  op: z.literal('settings'),
  enabled: z.boolean(),
  calls: z.boolean(),
  retention: z.number().int().min(1).max(90),
  relay: z.boolean().optional(),
})
export const chatInput = z.discriminatedUnion('op', [
  settings,
  send,
  z.strictObject({ op: z.literal('ice') }),
  z.strictObject({ op: z.literal('poll') }),
  z.strictObject({ op: z.literal('download'), id }),
  z.strictObject({ op: z.enum(['summary', 'knowledge']), ids: z.array(id).min(1).max(30) }),
])
const packet = send
  .omit({ op: true })
  .extend({ id, from: member, at: z.number().int().positive(), expires: z.number().int().positive() })
type Packet = z.infer<typeof packet>
type Wire = z.infer<typeof publication>
const context = (ch: Channel | OrganizationChannel, m: Pick<Wire, 'id' | 'kind'>) => ({
  department: ch.scope,
  id: 'chat/' + m.id,
  revision: m.kind,
})
const managedChannels = (ch: Channel | OrganizationChannel) =>
  ch.policy.chatChannels ?? (ch.login || ch.url === 'https://sync.b3inbox.com' ? [] : undefined)
const validate = (ch: Channel | OrganizationChannel, m: Packet, kind: Wire['kind']) => {
  const members = new Set(m.members)
  if (
    m.expires <= Date.now() ||
    m.at > Date.now() + 30000 ||
    m.expires - m.at > (kind === 'presence' || kind === 'signal' ? 90000 : 90 * 86400000) ||
    m.expires <= m.at
  )
    throw Error('Expired event.')
  if (
    members.size !== m.members.length ||
    (members.size && !members.has(m.from)) ||
    m.members.some(
      (id) => !ch.policy.members.some((p) => p.device.id === id && p.departments.includes(ch.scope)),
    )
  )
    throw Error('Invalid room members.')
  if (
    kind === 'signal'
      ? !m.target || !m.signal || !members.has(m.target) || members.size !== 2 || m.target === m.from
      : m.signal || m.target
  )
    throw Error('Invalid call recipients.')
  if (
    m.meeting &&
    (kind !== 'message' ||
      m.meeting.at <= m.at ||
      m.meeting.at >= m.expires ||
      m.meeting.guests.some(
        (id) =>
          id === m.from ||
          (members.size && !members.has(id)) ||
          !ch.policy.members.some((p) => p.device.id === id && p.departments.includes(ch.scope)),
      ))
  )
    throw Error('Invalid meeting time or participants.')
  const managed = managedChannels(ch)
  if (managed && kind !== 'presence') {
    const channel = managed.find((r) => r.scope === ch.scope && r.room === m.room)
    const audience: string[] = m.signal
      ? z.array(member).max(64).parse(JSON.parse(m.signal).audience)
      : m.members
    const expected =
      m.room === 'direct'
        ? m.members
        : m.room === 'general' || m.room.startsWith('ticket-')
          ? []
          : channel?.members
    if (
      !expected ||
      (m.room === 'direct' && expected.length !== 2) ||
      JSON.stringify([...expected].sort()) !== JSON.stringify([...audience].sort()) ||
      (m.signal && expected.length && m.members.some((id) => !expected.includes(id)))
    )
      throw Error('Channel access denied.')
  }
  if ((kind === 'attachment') !== !!m.attachment || (kind === 'message' && !m.text.trim()))
    throw Error('Invalid message.')
}
export async function encodeChat(
  ch: Channel | OrganizationChannel,
  m: Packet,
  kind: Wire['kind'],
): Promise<Wire> {
  validate(ch, m, kind)
  if (ch instanceof OrganizationChannel) {
    if (m.from !== ch.trust.keys.device.id || m.ticket || m.room.startsWith('ticket-'))
      throw Error('Invalid organization message.')
    return publication.parse({
      id: m.id,
      kind,
      cipher: await ch.encrypt(m.id, kind, m.members, JSON.stringify(m)),
    })
  }
  const policy = ch.policy,
    keys = ch.trust.keys
  if (m.from !== keys.device.id) throw Error('Wrong device.')
  const body = m.members.length
    ? { private: await encryptRoom(policy, ch.scope, m.members, JSON.stringify(m)) }
    : { public: m }
  const cipher =
    'b3.' +
    policy.epoch +
    '.' +
    (await seal(policy, keys, context(ch, { id: m.id, kind }), JSON.stringify(body)))
  return publication.parse({ id: m.id, kind, cipher })
}
export async function decodeChat(ch: Channel | OrganizationChannel, w: Wire) {
  if (ch instanceof OrganizationChannel) {
    const result = await ch.decrypt(w.id, w.kind, w.cipher)
    if (!result) return
    const m = packet.parse(JSON.parse(result.text))
    if (
      m.id !== w.id ||
      m.from !== result.from ||
      m.ticket ||
      m.room.startsWith('ticket-') ||
      (m.members.length && !m.members.includes(ch.trust.keys.device.id))
    )
      throw Error('Invalid organization message.')
    validate(ch, m, w.kind)
    return m
  }
  const p = ch.policy,
    keys = ch.trust.keys,
    prefix = 'b3.' + p.epoch + '.'
  if (!w.cipher.startsWith(prefix)) return
  const envelope = w.cipher.slice(prefix.length)
  const content = JSON.parse(await open(p, keys, context(ch, w), envelope))
  const inner = content.private ? await decryptRoom(keys, content.private) : undefined
  if (content.private && !inner) return
  const m = packet.parse(inner ? JSON.parse(inner) : content.public)
  if (
    m.id !== w.id ||
    m.from !== decodeProtectedHeader(envelope).kid ||
    !!inner !== !!m.members.length ||
    (inner && !m.members.includes(keys.device.id))
  )
    throw Error('Message identity mismatch.')
  validate(ch, m, w.kind)
  return m
}
const ice = z
  .array(
    z.object({
      urls: z.union([z.string(), z.array(z.string()).max(12)]),
      username: z.string().optional(),
      credential: z.string().optional(),
    }),
  )
  .max(8)
  .refine((rows) =>
    rows.every((r) =>
      [r.urls]
        .flat()
        .every((url) => /^(stun|turn|turns):[a-z0-9.\[\]:-]+(\?transport=(tcp|udp))?$/i.test(url)),
    ),
  )
const off = { enabled: false, calls: false, retention: 30, relay: false }
type Hooks = {
  current: () => boolean
  download: (attachment: NonNullable<ChatMessage['attachment']>) => Promise<void>
  assist: (task: 'summary' | 'knowledge', text: string) => Promise<string>
  ticket: (id: string) => boolean
}
export class TeamChat {
  private scope = ''
  private pending = Promise.resolve()
  private cursor = 0
  private seen = new Map<string, number>()
  private history = new Map<string, Packet>()
  private heartbeat = 0
  private turn?: { iceServers: RTCIceServer[]; expiresAt: number }
  private config: Omit<z.infer<typeof settings>, 'op'> = off
  constructor(private db: DatabaseSync) {
    db.exec(
      'create table if not exists chatPosition(scope text primary key,cursor integer);create table if not exists chatPrefs(scope text primary key,data text);create table if not exists chatHistory(scope text,id text,cipher text,expires integer,primary key(scope,id))',
    )
    this.cleanup()
  }
  cleanup() {
    this.db.prepare('delete from chatHistory where expires<=?').run(Date.now())
  }
  private context(team: Team | OrganizationChat) {
    const ch = team.channel!
    const policy = ch.policy,
      me = ch.trust.keys.device.id
    if (policy.allowChat === false) throw Error('Chat disabled by your organization.')
    const people = policy.members.filter((m) => m.departments.includes(ch.scope))
    if (!people.some((m) => m.device.id === me)) throw Error('You are not enrolled in this department.')
    return {
      ch,
      policy,
      me,
      people,
      key: JSON.stringify([policy.company, policy.epoch, ch.scope, me, team.url, team.mode]),
    }
  }
  controller(team: Team | OrganizationChat | undefined, id: string) {
    if (!team || !this.calls(team)) return
    const { policy, people, me } = this.context(team)
    const member = people.find((m) => m.device.id === id)
    if (!member || me === id || policy.allowRemoteControl !== true || policy.validUntil <= Date.now())
      return
    return (
      member.device.name.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ') +
      ' · ' +
      id +
      ' · policy ' +
      policy.epoch
    )
  }
  calls(team?: Team | OrganizationChat) {
    try {
      return (
        !!team?.channel &&
        this.config.enabled &&
        this.config.calls &&
        team.channel.policy.allowCalls !== false &&
        this.scope === this.context(team).key
      )
    } catch {
      return false
    }
  }
  run(team: Team | OrganizationChat | undefined, input: ChatInput, hooks: Hooks) {
    const task = this.pending.then(() => this.perform(team, chatInput.parse(input), hooks))
    this.pending = task.then(
      () => {},
      () => {},
    )
    return task
  }
  private async perform(
    team: Team | OrganizationChat | undefined,
    input: ChatInput,
    hooks: Hooks,
  ): Promise<ChatState> {
    if (!team?.channel || !['cloud', 'node', 'mesh', 'peer'].includes(team.mode ?? ''))
      return {
        ...off,
        mode: 'offline',
        error: 'Connect a department in Security & sync using encrypted cloud, coordinator or mesh.',
        department: '',
        peers: [],
        me: '',
        messages: [],
        iceServers: [],
      }
    const { ch, policy, me, people, key } = this.context(team)
    const check = () => {
      if (!hooks.current() || ch.policy !== policy || team.channel !== ch)
        throw Error('Team changed. Reopen chat.')
    }
    check()
    const remember = async (w: Wire, save: boolean) => {
      if (this.history.has(w.id)) return
      const m = await decodeChat(ch, w)
      if (!m) return
      check()
      if (w.kind === 'presence') {
        this.seen.set(m.from, Math.max(m.at, this.seen.get(m.from) ?? 0))
        return
      }
      if (m.signal && (m.target !== me || !this.config.calls)) return
      const expires = Math.min(m.expires, m.at + this.config.retention * 86400000)
      if (expires <= Date.now()) return
      if (save && !m.signal)
        this.db
          .prepare('insert or ignore into chatHistory values(?,?,?,?)')
          .run(key, w.id, JSON.stringify(w), expires)
      this.history.set(w.id, { ...m, expires })
    }
    if (this.scope !== key) {
      this.scope = key
      this.history.clear()
      this.seen.clear()
      this.cursor = 0
      this.turn = undefined
      this.heartbeat = 0
      const row = this.db.prepare('select data from chatPrefs where scope=?').get(key)
      if (team.mode === 'cloud')
        this.cursor = Number(
          this.db.prepare('select cursor from chatPosition where scope=?').get(key)?.cursor ?? 0,
        )
      this.config = row
        ? settings.omit({ op: true }).parse(JSON.parse(String(row.data)))
        : team instanceof OrganizationChat
          ? { ...off, enabled: true }
          : off
      if (this.config.enabled)
        for (const r of this.db
          .prepare(
            'select cipher from chatHistory where scope=? and expires>? order by rowid desc limit 500',
          )
          .all(key, Date.now()))
          await remember(publication.parse(JSON.parse(String(r.cipher))), false).catch(() => {})
    }
    check()
    if (input.op === 'settings') {
      const { op, ...prefs } = input
      if (
        prefs.enabled &&
        (prefs.retention > (policy.chatRetentionDays ?? 90) ||
          (prefs.calls && policy.allowCalls === false) ||
          (prefs.relay && policy.allowRelay === false))
      )
        throw Error('Check organization call and retention limits.')
      this.config = {
        ...prefs,
        calls: prefs.enabled && prefs.calls,
        relay: prefs.enabled && prefs.calls && team.mode === 'cloud' && !!prefs.relay,
      }
      this.db
        .prepare('insert or replace into chatPrefs values(?,?)')
        .run(key, JSON.stringify(this.config))
      for (const m of this.history.values()) {
        m.expires = Math.min(m.expires, m.at + prefs.retention * 86400000)
        this.db
          .prepare('update chatHistory set expires=min(expires,?) where scope=? and id=?')
          .run(m.expires, key, m.id)
      }
      if (!this.config.calls)
        for (const m of this.history.values()) if (m.signal) this.history.delete(m.id)
      if (!this.config.relay) this.turn = undefined
      if (!this.config.enabled) {
        this.history.clear()
        this.seen.clear()
        this.cursor = 0
        this.heartbeat = 0
        this.db.prepare('delete from chatPosition where scope=?').run(key)
        this.db.prepare('delete from chatHistory where scope=?').run(key)
      }
    }
    this.cleanup()
    for (const m of this.history.values()) if (m.expires <= Date.now()) this.history.delete(m.id)
    const state: ChatState = {
      ...this.config,
      groupCalls: team instanceof OrganizationChat && team.groupCalls && policy.allowCalls !== false,
      organization: team instanceof OrganizationChat,
      channels: managedChannels(ch)
        ?.filter((r) => r.scope === ch.scope && r.members.includes(me))
        .map((r) => ({ room: r.room, members: [...r.members].sort() })),
      blockedExport: !policy.allowExport,
      canHostControl: controlHost() && policy.allowRemoteControl === true,
      blockedCalls: policy.allowCalls === false,
      blockedRelay: policy.allowRelay === false,
      maxRetention: policy.chatRetentionDays ?? 90,
      mode: team.mode!,
      me,
      department: team.department,
      messages: [],
      peers: people.map(({ device }) => ({ id: device.id, name: device.name, online: false })),
      iceServers: [],
    }
    if (!this.config.enabled)
      return { ...state, retention: Math.min(state.retention, policy.chatRetentionDays ?? 90) }
    const publish = async (data: Omit<ChatMessage, 'from' | 'id' | 'at'>, kind: Wire['kind']) => {
      const ttl = kind === 'signal' || kind === 'presence' ? 90 : this.config.retention * 86400
      const group = paidEvent(data)
      if (group && (!this.config.calls || !state.groupCalls))
        throw Error('Group calls and scheduling require a paid organization.')
      const at = Date.now(),
        w = await encodeChat(
          ch,
          { ...data, from: me, id: randomUUID(), at, expires: at + ttl * 1000 },
          kind,
        )
      check()
      z.object({ cursor: z.number() }).parse(
        await team.chat({ op: 'publish', ...w, ttl, ...(group ? { group: true } : {}) }),
      )
      await remember(w, true)
    }
    if (input.op === 'send') {
      const { op, ...data } = input
      if (data.attachment && !policy.allowExport) throw Error('Attachment sharing disabled.')
      if (data.ticket && !hooks.ticket(data.ticket))
        throw Error('This ticket is outside the connected department.')
      if (data.signal) {
        if (!this.config.calls || !data.target) throw Error('Enable calls first.')
        data.members = [me, data.target]
      }
      data.members.sort()
      if (data.parent) {
        const parent = this.history.get(data.parent)
        if (
          !parent ||
          parent.room !== data.room ||
          JSON.stringify(parent.members) !== JSON.stringify(data.members)
        )
          throw Error('Thread and room must match.')
      }
      await publish(data, data.signal ? 'signal' : data.attachment ? 'attachment' : 'message')
    } else if (input.op === 'download') {
      const file = this.history.get(input.id)?.attachment
      if (!file || !policy.allowExport) throw Error('File export is unavailable.')
      await hooks.download(file)
    } else if (input.op === 'summary' || input.op === 'knowledge') {
      if (!policy.allowExport) throw Error('The organization has disabled export.')
      const messages = input.ids.map((id) => this.history.get(id))
      if (
        messages.some(
          (m) =>
            !m ||
            m.signal ||
            m.room !== messages[0]?.room ||
            JSON.stringify(m.members) !== JSON.stringify(messages[0]?.members),
        )
      )
        throw Error('Select messages from one conversation.')
      state.result = await hooks.assist(input.op, JSON.stringify(messages.map((m) => m!.text)))
    } else if (input.op === 'poll' || input.op === 'settings')
      try {
        if (!(team instanceof OrganizationChat) && Date.now() - this.heartbeat > 30000) {
          await publish({ room: 'general', members: [], text: '' }, 'presence')
          this.heartbeat = Date.now()
        }
        check()
        for (let batch = 0; batch < 5; batch++) {
          const result = page.parse(await team.chat({ op: 'poll', after: this.cursor }))
          check()
          if (result.more && result.cursor <= this.cursor) throw Error('Invalid chat cursor.')
          if (
            team instanceof OrganizationChat &&
            result.items.some((item) => {
              try {
                const kid = decodeProtectedHeader(item.cipher.slice(5)).kid
                return !people.some((p) => p.device.id === kid)
              } catch {
                return false
              }
            })
          ) {
            // A newly connected sender may have published before our next directory refresh.
            // Leave the cursor untouched if the authorized recipient list changed.
            await team.refresh(true)
            if (team.channel !== ch) throw Error('Chat membership changed.')
          }
          for (const w of result.items) await remember(w, true).catch(() => {})
          check()
          this.cursor = result.cursor
          if (team.mode === 'cloud' && result.items.length)
            this.db.prepare('insert or replace into chatPosition values(?,?)').run(key, this.cursor)
          if (!result.more) break
        }
      } catch {
        if (team instanceof OrganizationChat && team.channel !== ch)
          throw Error('Refreshing conversations…')
        state.error =
          team instanceof OrganizationChat
            ? 'Reconnecting to your team…'
            : 'Unable to sync. Verify chat is enabled on your team server.'
      }
    check()
    if (this.config.calls && input.op === 'ice')
      try {
        if (this.config.relay) {
          if (!this.turn || this.turn.expiresAt < Date.now() / 1000 + 60)
            this.turn = z
              .object({ iceServers: ice, expiresAt: z.number() })
              .parse(await team.chat({ op: 'turn' }))
          state.iceServers = this.turn.iceServers
        } else if (process.env.B3_CHAT_ICE_SERVERS)
          state.iceServers = ice.parse(JSON.parse(process.env.B3_CHAT_ICE_SERVERS))
      } catch {
        throw Error('Call relay unavailable. Check your team settings.')
      }
    check()
    state.peers = people.map(({ device: d }) => ({
      id: d.id,
      name: d.name,
      online: d.id === me || Date.now() - (this.seen.get(d.id) ?? 0) < 80000,
    }))
    const recent = [...this.history.values()].sort((a, b) => a.at - b.at)
    for (const old of recent.slice(0, -500)) this.history.delete(old.id)
    state.messages = recent.slice(-500)
    return state
  }
}
