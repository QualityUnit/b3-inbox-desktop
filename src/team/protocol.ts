import { z } from 'zod'
const text = z.string().min(1).max(512)
export const key = z.object({ host: text, department: text, id: text, revision: text }).strict()
export const operation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('read'), keys: z.array(key).max(100) }),
  z.object({
    op: z.literal('save'),
    key,
    version: z.number().int().nonnegative(),
    body: z.string().min(1).max(340000),
  }),
  z.object({ op: z.literal('claim'), key, version: z.number().int().positive() }),
  z.object({ op: z.enum(['sent', 'resolved', 'uncertain']), key, claim: text }),
  z.object({ op: z.literal('invalidate'), key }),
])
export const record = z.object({
  id: text,
  revision: text,
  version: z.number().int().positive(),
  author: text,
  updated: z.number(),
  state: z.enum(['draft', 'sending', 'sent', 'resolved', 'uncertain', 'superseded']),
  body: z.string().max(340000),
})
export const returnedRecord = record.extend({
  reviewRequired: z.boolean().optional(),
  canApprove: z.boolean().optional(),
  approvedBy: text.optional(),
  alternatives: z.array(record).max(8).optional(),
})
export type RecordData = z.infer<typeof record>
export type Key = z.infer<typeof key>
export type Operation = z.infer<typeof operation>

// The local storage protocols deliberately do not accept this hosted operation.
export type ChannelOperation = Operation | { op: 'approve'; key: Key; version: number }

// Both transports accept opaque ticket handles and signed encrypted content only.
const handle = /^[A-Za-z0-9_-]{43}$/
const envelope = /^b3\.[1-9]\d{0,14}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
export function isSealed(op: ChannelOperation) {
  const keys = op.op === 'read' ? op.keys : [op.key]
  return (
    !!keys.length &&
    keys.every(
      (k) =>
        handle.test(k.revision) &&
        handle.test(k.id.replace(/^k\.(?:c\.)?/, '')) &&
        (!k.id.startsWith('k.') || op.op === 'read' || (op.op === 'save' && op.version === 0)),
    ) &&
    (op.op !== 'save' || envelope.test(op.body))
  )
}

// Normalize only after checking the submitting account's transport grant.
// Company package handles are derived from that company's secret index key.
export function storageKey(k: Key): Key {
  return k.id.startsWith('k.c.') ? { ...k, host: '', department: '' } : k
}
