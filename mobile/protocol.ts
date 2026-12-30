import { hostedRelay } from './relay.ts'
import { fromByteArray, toByteArray } from 'base64-js'
import nacl from 'tweetnacl'
import { z } from 'zod'

export function encode(bytes: Uint8Array) {
  return fromByteArray(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function decode(text: string) {
  if (!/^[\w-]+$/.test(text) || text.length % 4 === 1) throw Error('Invalid encoding')
  const bytes = toByteArray(text + '='.repeat((4 - (text.length % 4)) % 4))
  if (encode(bytes) !== text) throw Error('Invalid encoding')
  return bytes
}
const secret = z
  .string()
  .length(43)
  .refine((v) => {
    try {
      return decode(v).length === 32
    } catch {
      return false
    }
  })
function endpoint(input: string, relay: boolean) {
  if (relay && input === hostedRelay) return true
  try {
    const url = new URL(input)
    return (
      url.protocol === (relay ? 'wss:' : 'https:') &&
      !!url.hostname &&
      url.port !== '0' &&
      input === url.protocol + '//' + url.host + (relay ? '/v1/mobile' : '')
    )
  } catch {
    return false
  }
}
const ticket = z.union([
  z.strictObject({ origin: z.string().refine((v) => endpoint(v, false)), token: secret }),
  z
    .strictObject({ relay: z.string().refine((v) => endpoint(v, true)), room: secret, key: secret })
    .refine((v) => v.key !== v.room),
])
export type Ticket = z.infer<typeof ticket>
const prefix = 'b3inbox://pair#'
export function parseQR(input: string): Ticket {
  if (input.length > 2048 || !input.startsWith(prefix)) throw Error('Expected a native pairing code')
  return ticket.parse(JSON.parse(new TextDecoder().decode(decode(input.slice(prefix.length)))))
}

function nonce(direction: 1 | 2, count: number, salt: Uint8Array) {
  if (!Number.isInteger(count) || count < 1 || count > 0xffffffff) throw Error('Counter out of range')
  const bytes = new Uint8Array(24)
  if (salt.length !== 16) throw Error('Invalid nonce')
  bytes[0] = direction
  bytes.set(salt, 1)
  new DataView(bytes.buffer).setUint32(20, count, false)
  return bytes
}
const frameLimit = 2 * 1024 * 1024
export function frame(
  key: Uint8Array,
  direction: 1 | 2,
  count: number,
  value: unknown,
  salt: Uint8Array = crypto.getRandomValues(new Uint8Array(16)),
) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  let box: Uint8Array
  try {
    box = nacl.secretbox(bytes, nonce(direction, count, salt), key)
  } finally {
    bytes.fill(0)
  }
  const data = new Uint8Array(16 + box.length)
  data.set(salt)
  data.set(box, 16)
  const encoded = encode(data)
  if (encoded.length > frameLimit) throw Error('Response too large')
  return encoded
}
export function unframe(key: Uint8Array, direction: 1 | 2, count: number, raw: string): unknown {
  if (typeof raw !== 'string' || raw.length > frameLimit) throw Error('Invalid frame')
  const data = decode(raw)
  const bytes = nacl.secretbox.open(
    data.subarray(16),
    nonce(direction, count, data.subarray(0, 16)),
    key,
  )
  if (!bytes) throw Error('Invalid encrypted message')
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } finally {
    bytes.fill(0)
  }
}
const op = z.enum(['chat', 'edit', 'approve', 'send'])
export type Op = z.infer<typeof op>
export const pending = z.object({ passkey: secret.optional(), code: z.string().regex(/^\d{6}$/) })
export const pair = pending.extend({ token: secret })
export const response = z.strictObject({ status: z.number().int().min(100).max(599), data: z.unknown() })
const draft = z.object({
  id: z.string().regex(/^[\w-]{22}$/),
  version: z.number().int().positive(),
  subject: z.string().max(50000),
  body: z.string().max(50000),
  actions: z.array(op).max(4),
})
export type Draft = z.infer<typeof draft>
export const listing = z.object({
  calling: z.boolean().optional(),
  remaining: z.number().int().positive().max(900000),
  items: z
    .array(draft)
    .max(10)
    .refine((items) => new Set(items.map((t) => t.id)).size === items.length),
})
export function action(op: Op, items: Draft[], text?: string) {
  if (
    !items.length ||
    items.length > 10 ||
    items.some((t) => !t.actions.includes(op)) ||
    new Set(items.map((t) => t.id)).size !== items.length
  )
    throw Error('Review current permissions')
  const targets = items.map(({ id, version }) => ({ id, version }))
  if (op === 'chat' || op === 'edit') {
    if (items.length !== 1 || !text?.trim() || text.length > (op === 'chat' ? 8000 : 50000))
      throw Error('Check your changes')
    return { op, targets, text }
  }
  return { op, targets, confirmed: true }
}

// Require the same content and permissions as the exact versions reviewed.
export function currentDrafts(approved: Draft[], latest: Draft[]) {
  return approved.every((item) =>
    latest.some(
      (d) =>
        d.id === item.id &&
        d.version === item.version &&
        d.subject === item.subject &&
        d.body === item.body &&
        d.actions.join() === item.actions.join(),
    ),
  )
}
