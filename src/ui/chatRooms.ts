import type { ChatMessage, ChatState } from '../team/chatTypes'

export type Room = Pick<ChatMessage, 'room' | 'members'>
export type Person = ChatState['peers'][number]
export const general: Room = { room: 'general', members: [] }
export const direct = (me: string, id: string): Room => ({ room: 'direct', members: [me, id].sort() })
export const keyFor = (r: Room) => JSON.stringify([r.room, [...r.members].sort()])
export function title(r: Room, people: Map<string, Person>, me: string) {
  if (r.room === 'direct' && r.members.length === 2) {
    const id = r.members.find((x) => x !== me)
    return id ? people.get(id)?.name || id : 'Direct message'
  }
  return r.room.startsWith('ticket-') ? 'Ticket ' + r.room.slice(7) : r.room
}
export function organize(state: ChatState, created: Room[], context?: Room) {
  const people = new Map(state.peers.map((p) => [p.id, p]))
  const rooms = new Map<string, Room>()
  const timeline = new Map<string, ChatMessage[]>()
  const added = new Set<string>()
  const add = (r: Room) => rooms.set(keyFor(r), { room: r.room, members: r.members })
  add(general)
  if (context) add(context)
  ;(state.channels ?? created).forEach(add)
  for (const p of state.peers) if (p.id !== state.me) add(direct(state.me, p.id))
  for (const m of state.messages) {
    if (added.has(m.id) || m.signal !== undefined || m.target !== undefined) continue
    if (m.members.length && (!m.members.includes(state.me) || !m.members.includes(m.from))) continue
    if (m.room === 'direct' && m.members.length !== 2) continue
    added.add(m.id)
    add(m)
    const k = keyFor(m)
    if (!timeline.has(k)) timeline.set(k, [])
    timeline.get(k)!.push(m)
  }
  for (const rows of timeline.values()) rows.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
  return { people, rooms, timeline }
}
// Signaling is per recipient. Only deliver to this conversation, including
// the correct participant in DMs, which all use the same wire room name.
// Carry the conversation audience inside the encrypted, per-recipient signal.
// A channel and a private group can have the same visible name.
export function encodeSignal(payload: string, room: Room) {
  const data = JSON.parse(payload)
  return JSON.stringify({ ...data, audience: room.members })
}
export function signalRoom(m: ChatMessage, me: string, peers: Person[]): Room | undefined {
  if (
    !m.signal ||
    m.target !== me ||
    m.members.length !== 2 ||
    !m.members.includes(me) ||
    !m.members.includes(m.from) ||
    m.from === me
  )
    return
  try {
    const { audience, room } = JSON.parse(m.signal)
    if (
      room !== m.room ||
      !Array.isArray(audience) ||
      audience.length > 64 ||
      new Set(audience).size !== audience.length
    )
      return
    if (room === 'direct' && audience.length !== 2) return
    if (audience.length && (!audience.includes(me) || !audience.includes(m.from))) return
    const allowed = new Set(peers.map((p) => p.id))
    allowed.add(me)
    if (!allowed.has(m.from) || audience.some((id) => !allowed.has(id))) return
    return { room, members: audience.sort() }
  } catch {
    return
  }
}
export function addressed(m: ChatMessage, r: Room, me: string, peers: Person[]) {
  if (m.room !== r.room) return false
  const route = signalRoom(m, me, peers)
  return !!route && keyFor(route) === keyFor(r)
}
export function invitation(m: ChatMessage, now: number) {
  if (!m.signal) return
  try {
    const v = JSON.parse(m.signal)
    if (
      v?.v === 1 &&
      v.type === 'invite' &&
      v.room === m.room &&
      Array.isArray(v.members) &&
      typeof v.call === 'string' &&
      v.members[0] === m.from &&
      v.members.includes(m.target) &&
      Number.isFinite(v.at) &&
      Math.abs(now - v.at) < 45000
    )
      return v.call as string
  } catch {
    /* The calling component validates signal contents. */
  }
}
