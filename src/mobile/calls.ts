import { z } from 'zod'
import type { ChatInput, ChatState } from '../team/chatTypes'
import { direct, addressed, encodeSignal, general, signalRoom, type Room } from '../ui/chatRooms'

const id = z.string().min(1).max(512)
const roster = z
  .array(id)
  .min(2)
  .max(6)
  .refine((a) => new Set(a).size === a.length)
const base = { peer: id, call: z.uuid() }
const sdp = z
  .string()
  .min(1)
  .max(48000)
  .regex(/^v=0\r?\n/)
const input = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('people') }),
  z.strictObject({
    op: z.literal('schedule'),
    at: z.number().int().positive(),
    guests: z.array(id).min(1).max(5),
    video: z.boolean(),
  }),
  z.strictObject({
    op: z.literal('invite'),
    call: z.uuid(),
    peer: id.optional(),
    peers: z.array(id).min(1).max(5).optional(),
    video: z.boolean(),
  }),
  z.strictObject({ op: z.literal('accept'), ...base }),
  z.strictObject({ op: z.literal('decline'), ...base }),
  z.strictObject({ op: z.literal('poll'), call: z.uuid(), peer: id.optional() }),
  z.strictObject({ op: z.literal('offer'), ...base, sdp }),
  z.strictObject({ op: z.literal('answer'), ...base, sdp }),
  z.strictObject({ op: z.literal('leave'), call: z.uuid(), peer: id.optional() }),
])
const invite = z.object({
  type: z.literal('invite'),
  v: z.literal(1),
  call: z.uuid(),
  members: roster,
  video: z.boolean(),
  at: z.number().int(),
})
type Session = {
  me: string
  call: string
  room: Room
  members: string[]
  started: number
  last: number
  seq: number
  legacy: boolean
  accepted: Set<string>
  dismissed: Set<string>
  sent: Set<string>
  offers: Map<string, string>
  answers: Map<string, string>
}
function fresh(at: unknown, now: number) {
  return typeof at === 'number' && Number.isSafeInteger(at) && now - at < 45000 && at - now <= 10000
}
function active(s: Session) {
  return s.members.filter((id) => s.accepted.has(id) && !s.dismissed.has(id))
}
export function phoneCalls() {
  let current: Session | undefined
  let next = 0
  let shown: string | undefined
  const seen = new Set<string>()
  return {
    reset() {
      current = undefined
      next = 0
      shown = undefined
      seen.clear()
    },
    async run(
      raw: unknown,
      valid: () => boolean,
      chat: (input: ChatInput) => Promise<ChatState>,
      scheduleAllowed = false,
    ) {
      const m = input.parse(raw)
      if (!valid()) throw Error()
      const state = await chat({ op: m.op === 'invite' || m.op === 'accept' ? 'ice' : 'poll' })
      const { me } = state
      const groupCalls = state.groupCalls === true
      const canSchedule = groupCalls && scheduleAllowed === true
      function check(s: ChatState, members: string[]) {
        if (
          !valid() ||
          s.me !== me ||
          !s.enabled ||
          !s.calls ||
          s.blockedCalls ||
          s.error ||
          (members.length > 2 && s.groupCalls !== true) ||
          !members.every((id) => id === me || s.peers.some((p) => p.id === id))
        )
          throw Error()
      }
      check(state, [])
      const peers = state.peers.filter((p) => p.id !== me)
      const now = Date.now()
      async function send(
        c: Pick<Session, 'members' | 'room' | 'call'>,
        target: string,
        type: string,
        extra: object = {},
      ) {
        check(state, c.members)
        const result = await chat({
          op: 'send',
          room: c.room.room,
          members: [me, target].sort(),
          text: '',
          target,
          signal: encodeSignal(
            JSON.stringify({
              v: 1,
              type,
              room: c.room.room,
              call: c.call,
              at: Date.now(),
              ...(c.members.length > 2 ? { group: true } : {}),
              ...extra,
            }),
            c.room,
          ),
        })
        check(result, c.members)
      }
      function incoming() {
        for (const msg of [...state.messages].reverse()) {
          const room = signalRoom(msg, me, peers)
          if (!room) continue
          const parsed = invite.safeParse(JSON.parse(msg.signal!))
          if (!parsed.success) continue
          const { call, at, members, video } = parsed.data
          if (
            seen.has(call) ||
            !fresh(at, now) ||
            members[0] !== msg.from ||
            !members.includes(me) ||
            (!groupCalls && members.length > 2) ||
            members.some(
              (id) =>
                (room.members.length && !room.members.includes(id)) ||
                (id !== me && !peers.some((p) => p.id === id)),
            )
          )
            continue
          if (
            state.messages.some((entry) => {
              if (entry.from !== msg.from || !addressed(entry, room, me, peers)) return false
              const s = JSON.parse(entry.signal!)
              return s.v === 1 && s.type === 'leave' && s.call === call
            })
          )
            continue
          return { call, peer: msg.from, video, members, room }
        }
      }
      if (m.op === 'schedule') {
        const { at, guests, video } = m
        const members = roster.parse([me, ...guests])
        check(state, members)
        if (!canSchedule || at < now + 60000 || at >= now + state.retention * 86400000) throw Error()
        const result = await chat({
          op: 'send',
          ...general,
          meeting: { at, guests, video },
          text: (video ? 'Video' : 'Voice') + ' meeting · ' + new Date(at).toISOString(),
        })
        check(result, members)
        return {}
      }
      if (m.op === 'people') {
        const found = incoming()
        shown = JSON.stringify(found)
        const incomingPeers = found?.members ?? []
        const visible = [
          ...peers.filter((p) => incomingPeers.includes(p.id)),
          ...peers.filter((p) => !incomingPeers.includes(p.id)),
        ]
        return {
          peers: visible.slice(0, 200).map(({ id, name, online }) => ({ id, name, online })),
          groupCalls,
          retention: state.retention,
          canSchedule,
          upcoming: canSchedule
            ? state.messages
                .flatMap((msg) => {
                  const meeting = msg.meeting
                  if (
                    !meeting ||
                    msg.from !== me ||
                    msg.room !== 'general' ||
                    msg.members.length ||
                    msg.signal ||
                    msg.target ||
                    meeting.at < now - 3600000 ||
                    !meeting.guests.every((id) => visible.slice(0, 200).some((p) => p.id === id))
                  )
                    return []
                  return [{ at: meeting.at, guests: meeting.guests, video: meeting.video }]
                })
                .sort((a, b) => a.at - b.at)
                .slice(0, 20)
            : [],
          ...(found
            ? {
                incoming: {
                  peer: found.peer,
                  call: found.call,
                  members: found.members,
                  video: found.video,
                },
              }
            : {}),
        }
      }
      if (m.op === 'invite' || m.op === 'accept' || m.op === 'decline') {
        if (seen.has(m.call) || (current && now - current.last < 12000)) throw Error()
        let members: string[], room: Room
        if (m.op === 'invite') {
          if (now < next || !!m.peers === !!m.peer) throw Error()
          members = roster.parse([me, ...(m.peers ?? [m.peer!])])
          check(state, members)
          room = members.length === 2 ? direct(me, members[1]) : general
          next = now + 5000
        } else {
          const found = incoming()
          if (
            !found ||
            JSON.stringify(found) !== shown ||
            found.call !== m.call ||
            found.peer !== m.peer
          )
            throw Error()
          members = found.members
          room = found.room
        }
        shown = undefined
        seen.add(m.call)
        const c: Session = {
          me,
          members,
          room,
          call: m.call,
          started: now,
          last: now,
          seq: 0,
          legacy: m.op === 'invite' && !!m.peer,
          accepted: new Set([me]),
          dismissed: new Set(),
          sent: new Set(),
          offers: new Map(),
          answers: new Map(),
        }
        if (m.op === 'decline') {
          await send(c, m.peer, 'leave')
          return {}
        }
        if (m.op === 'invite') {
          for (const id of members.slice(1)) await send(c, id, 'invite', { members, video: m.video })
        } else await send(c, m.peer, 'join')
        if (!valid()) throw Error()
        current = c
        return { iceServers: state.iceServers, me, members }
      }
      const c = current
      if (!c || m.call !== c.call || me !== c.me || now - c.last > 12000 || now < c.last) throw Error()
      check(state, c.members)
      c.last = now
      const host = c.members[0]
      const first = (id: string) => c.members.indexOf(me) < c.members.indexOf(id)
      if (m.op === 'offer' || m.op === 'answer') {
        if (
          m.peer === me ||
          !active(c).includes(m.peer) ||
          c.sent.has(m.peer) ||
          first(m.peer) !== (m.op === 'offer') ||
          (m.op === 'answer' && !c.offers.has(m.peer))
        )
          throw Error()
        c.sent.add(m.peer)
        await send(c, m.peer, m.op, { sdp: m.sdp })
        return {}
      }
      if (m.peer !== undefined && (!c.legacy || m.peer !== c.members[1])) throw Error()
      if (m.op === 'leave') {
        current = undefined
        for (const id of c.members)
          if (id !== me && !c.dismissed.has(id) && (host === me || id === host || c.accepted.has(id)))
            await send(c, id, 'leave')
        return {}
      }
      let broadcast = false
      for (const msg of state.messages) {
        const from = msg.from
        if (!c.members.includes(from) || c.dismissed.has(from) || !addressed(msg, c.room, me, peers))
          continue
        const s = JSON.parse(msg.signal!)
        if (s.v !== 1 || s.call !== c.call || !fresh(s.at, now)) continue
        if (s.type === 'leave') {
          if (from === host) {
            current = undefined
            return { ended: true }
          }
          c.dismissed.add(from)
          if (c.accepted.delete(from)) broadcast = host === me
        }
        if (s.type === 'join' && me === host && !c.accepted.has(from) && now - c.started <= 45000) {
          c.accepted.add(from)
          broadcast = true
        }
        if (s.type === 'members' && from === host && Number.isSafeInteger(s.seq) && s.seq > c.seq) {
          const ids = roster.safeParse(s.members)
          if (
            !ids.success ||
            ids.data[0] !== host ||
            !ids.data.includes(me) ||
            ids.data.some((id) => !c.members.includes(id))
          )
            continue
          c.seq = s.seq
          for (const id of c.accepted) if (!ids.data.includes(id)) c.dismissed.add(id)
          c.accepted = new Set(ids.data)
        }
        // Offers can precede the host's roster update. Never return one before admission.
        if (s.type === 'offer' && !first(from) && !c.offers.has(from) && sdp.safeParse(s.sdp).success)
          c.offers.set(from, s.sdp)
        if (
          s.type === 'answer' &&
          first(from) &&
          c.sent.has(from) &&
          !c.answers.has(from) &&
          sdp.safeParse(s.sdp).success
        )
          c.answers.set(from, s.sdp)
      }
      const members = active(c)
      if (
        members.length < 2 &&
        (now - c.started > 45000 || c.dismissed.size === c.members.length - 1 || c.seq > 0)
      ) {
        current = undefined
        return { ended: true }
      }
      if (broadcast) {
        const seq = ++c.seq
        for (const id of members.slice(1)) await send(c, id, 'members', { members, seq })
      }
      if (c.legacy) return { joined: members.length > 1, answer: c.answers.get(c.members[1]) }
      const authorized = (entries: Map<string, string>) =>
        Object.fromEntries([...entries].filter(([id]) => members.includes(id)))
      return { members, offers: authorized(c.offers), answers: authorized(c.answers) }
    },
  }
}
