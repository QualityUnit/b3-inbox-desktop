import { z } from 'zod'
const key = z.string().min(1).max(512)
const scope = z.object({ host: key, department: key })
const sequence = z.number().int().nonnegative().safe()
export const publication = z.object({
  id: z.string().uuid(),
  kind: z.enum(['message', 'attachment', 'presence', 'signal']),
  cipher: z
    .string()
    .max(262144)
    .regex(/^b3\.[1-9]\d{0,14}\.[\w-]+\.[\w-]+\.[\w-]+$/),
})
export const page = z.object({
  cursor: sequence,
  more: z.boolean(),
  items: z.array(publication.extend({ expiresAt: sequence, cursor: sequence })).max(500),
})
export const chatRequest = z.discriminatedUnion('op', [
  scope.extend({ op: z.literal('poll'), after: sequence }).strict(),
  scope
    .extend({
      op: z.literal('publish'),
      ...publication.shape,
      ttl: z
        .number()
        .int()
        .min(1)
        .max(90 * 86400),
    })
    .strict(),
])
export type ChatRequest = z.infer<typeof chatRequest>
type Entry = z.infer<typeof page>['items'][number] & { scope: string }
// An opt-in coordinator or a mesh node buffers only opaque envelopes in RAM.
// Mesh peers pull, never remotely write to each other's buffers.
export class ChatBuffer {
  private rows: Entry[] = []
  private cursor = Date.now() * 1000
  private bytes = 0
  prune(now = Math.floor(Date.now() / 1000)) {
    this.rows = this.rows.filter((r) => {
      if (r.expiresAt > now) return true
      this.bytes -= r.cipher.length
      return false
    })
  }
  clear() {
    this.rows = []
    this.bytes = 0
  }
  handle(input: unknown, host: string, department: string, readOnly = false) {
    const req = chatRequest.parse(input)
    if (req.host !== host || req.department !== department) throw Error('Chat scope mismatch.')
    const scope = JSON.stringify([host, department])
    const now = Math.floor(Date.now() / 1000)
    this.prune(now)
    if (req.op === 'poll') {
      const matches = this.rows.filter((r) => r.scope === scope && r.cursor > req.after)
      const items = matches.slice(0, 20).map(({ scope, ...r }) => r)
      return {
        items,
        cursor: items.at(-1)?.cursor ?? Math.min(this.cursor, req.after),
        more: matches.length > items.length,
      }
    }
    if (readOnly) throw Error('Pull only.')
    const { kind, cipher, id } = req
    const prior = this.rows.find((r) => r.scope === scope && r.id === id)
    if (prior) return { cursor: prior.cursor }
    const expiresAt = now + Math.min(req.ttl, kind === 'signal' || kind === 'presence' ? 90 : 86400 * 90)
    this.rows.push({ kind, cipher, id, scope, expiresAt, cursor: ++this.cursor })
    this.bytes += cipher.length
    while (this.rows.length > 2000 || this.bytes > 16 * 1024 * 1024)
      this.bytes -= this.rows.shift()!.cipher.length
    return { cursor: this.cursor }
  }
}
