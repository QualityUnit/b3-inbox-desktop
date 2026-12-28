import type { Operation } from '../core/ticketActions'
import { checkAccess } from './access'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Message, Ticket } from '../types'

// https://api.freshservice.com/ — Filter Tickets, Conversations and Update Ticket
const id = z.number().int().positive()
const metadata = z.object({
  id,
  status: id,
  group_id: id.nullable(),
  source: id,
  updated_at: z.string().min(1),
  workspace_id: id.nullish(),
  spam: z.boolean().optional(),
  deleted: z.boolean().optional(),
})
const detail = metadata.extend({
  subject: z.string().nullish(),
  description_text: z.string().nullish(),
  created_at: z.string(),
  requester_id: id,
  responder_id: id.nullish(),
  requester: z.object({ email: z.string().nullish(), name: z.string().nullish() }).nullish(),
  cc_emails: z.array(z.string()).nullish(),
  reply_cc_emails: z.array(z.string()).nullish(),
})
const conversation = z.object({
  id,
  ticket_id: id,
  source: z.number().int(),
  private: z.boolean(),
  incoming: z.boolean(),
  body_text: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
  user_id: id.nullish(),
})
const ticketId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((v) => Number.isSafeInteger(Number(v)))
const eligible = (r: z.infer<typeof metadata>) =>
  r.status === 2 && [1, 2].includes(r.source) && !r.spam && !r.deleted
const group = (r: z.infer<typeof metadata>) => String(r.group_id ?? 'unassigned')
const busyUntil = new Map<string, number>()
const writing = new Set<string>()
const attempted = new Set<string>()

export function freshserviceOrigin(host: string) {
  const match = /^(?:https:\/\/)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.freshservice\.com)\/?$/i.exec(
    host.trim(),
  )
  if (!match) throw Error('Enter your HTTPS subdomain.freshservice.com hostname.')
  return 'https://' + match[1].toLowerCase()
}

export class Freshservice {
  private base: string
  constructor(
    host: string,
    private key: string,
  ) {
    this.base = freshserviceOrigin(host)
    if (!key.trim() || /[:\s]/.test(key)) throw Error('Freshservice API key required.')
  }
  private async request(path: string, method = 'GET', payload?: object) {
    const pause = () =>
      Error(
        'Freshservice rate limit reached. Try again in ' +
          Math.ceil(((busyUntil.get(this.base) ?? 0) - Date.now()) / 1000) +
          ' seconds.',
      )
    if ((busyUntil.get(this.base) ?? 0) > Date.now()) throw pause()
    const res = await fetch(new URL('/api/v2/' + path, this.base), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      headers: {
        Accept: 'application/json',
        Authorization: 'Basic ' + Buffer.from(this.key + ':X').toString('base64'),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload ? JSON.stringify(payload) : undefined,
    })
    if (
      res.status === 429 ||
      ['Remaining', 'Account-Remaining', 'Sublimit-Remaining'].some(
        (s) => res.headers.get('X-RateLimit-' + s) === '0',
      )
    ) {
      const retry = Number(res.headers.get('Retry-After'))
      const ms = Number.isSafeInteger(retry) && retry > 0 ? retry * 1000 : 60000
      busyUntil.set(this.base, Math.max(busyUntil.get(this.base) ?? 0, Date.now() + ms))
      if (res.status === 429) throw pause()
    }
    checkAccess(res.status)
    if (res.status !== 200 && !(method === 'POST' && res.status === 201))
      throw Error('Freshservice returned HTTP ' + res.status)
    return res.json() as Promise<unknown>
  }
  private async search(department: string, page = 1) {
    const query = 'status:2' + (department ? ' AND group_id:' + ticketId.parse(department) : '')
    const result = await this.request(
      'tickets/filter?' +
        new URLSearchParams({ query: '"' + query + '"', ...(page > 1 ? { page: String(page) } : {}) }),
    )
    return z.object({ tickets: z.array(metadata).max(30) }).parse(result).tickets
  }
  async testConnection(department: string) {
    await this.search(department)
  }

  private async read(key: string, department: string) {
    const path = 'tickets/' + ticketId.parse(key)
    const row = z
      .object({ ticket: detail })
      .parse(await this.request(path + '?include=requester')).ticket
    if (String(row.id) !== key) throw Error('Freshservice ticket identity mismatch.')
    if (!eligible(row) || (department && group(row) !== department)) return
    const history: z.infer<typeof conversation>[] = []
    const seen = new Set<number>()
    for (let page = 1; page <= 6; page++) {
      const { conversations: rows, meta } = z
        .object({
          conversations: z.array(conversation).max(100),
          meta: z.object({ count: z.number().int().nonnegative() }).optional(),
        })
        .parse(await this.request(path + '/conversations?per_page=100&order_type=asc&page=' + page))
      for (const entry of rows) {
        if (entry.ticket_id !== row.id || seen.has(entry.id))
          throw Error('Inconsistent Freshservice conversation history.')
        seen.add(entry.id)
        history.push(entry)
      }
      if (meta && history.length > meta.count)
        throw Error('Inconsistent Freshservice conversation count.')
      if (meta ? history.length === meta.count : rows.length < 100) break
      if (!rows.length) throw Error('Incomplete Freshservice conversation history.')
      if (page === 6) throw Error('Freshservice conversation exceeds the import limit.')
    }
    history.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
    const messages: Message[] = [
      {
        role: 'customer',
        text: row.description_text || '[Attachment or empty message]',
        at: row.created_at,
      },
    ]
    for (const entry of history) {
      // Email and form replies are public. Notes and status changes are context only.
      if (!entry.private && ![0, 1, 2, 3, 4].includes(entry.source)) return
      messages.push({
        role: entry.private || entry.source >= 2 ? 'note' : entry.incoming ? 'customer' : 'agent',
        text: entry.body_text || '[Attachment or empty message]',
        at: entry.created_at,
      })
    }
    if (messages.filter((m) => m.role !== 'note').at(-1)?.role !== 'customer') return
    const ticket: Ticket = {
      id: key,
      department: group(row),
      source: 'freshservice',
      updatedAt: row.updated_at,
      messages,
      subject: row.subject || '#' + key,
      customer: row.requester?.email || row.requester?.name || 'Requester ' + row.requester_id,
      revision: createHash('sha256')
        .update(JSON.stringify([this.base, row, history]))
        .digest('hex'),
    }
    return ticket
  }

  async list(
    department: string,
    cached: ReadonlyMap<string, Ticket> = new Map(),
    limit = 25,
  ): Promise<Ticket[]> {
    const seen = new Set<number>()
    const result: Ticket[] = []
    const rows = await this.search(department)
    for (let page = 2; page <= Math.ceil(limit / 30) && rows.length === (page - 1) * 30; page++) {
      rows.push(...(await this.search(department, page)))
    }
    rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    for (const row of rows) {
      if (!eligible(row) || (department && group(row) !== department) || seen.has(row.id)) continue
      seen.add(row.id)
      const key = String(row.id)
      const old = cached.get(key)
      // Search indexing may lag. Always bypass this optimization before a write.
      const item =
        old?.source === 'freshservice' &&
        old.id === key &&
        old.department === group(row) &&
        old.updatedAt === row.updated_at
          ? old
          : await this.read(key, department)
      if (item) result.push(item)
      if (result.length >= limit) break
    }
    return result
  }

  async isCurrent(t: Ticket) {
    if (t.source !== 'freshservice') return false
    const fresh = await this.read(t.id, t.department)
    return !!fresh && fresh.department === t.department && fresh.revision === t.revision
  }

  async manage(item: Ticket, op: Operation) {
    if (!['pending', 'close', 'note'].includes(op.kind)) throw Error('Unsupported action.')
    return this.act(item, op.kind as 'pending' | 'close' | 'note', op.value ?? '')
  }
  async act(
    t: Ticket,
    action: 'send' | 'resolve' | 'pending' | 'close' | 'note',
    body: string,
  ): Promise<void> {
    if (t.source !== 'freshservice' || !['send', 'resolve', 'pending', 'close', 'note'].includes(action))
      throw Error('Invalid Freshservice action.')
    if (action === 'send' && !body.trim()) throw Error('A reply cannot be empty.')
    const path = 'tickets/' + ticketId.parse(t.id)
    const lock = this.base + '/' + path
    if (attempted.has(t.revision))
      throw Error(
        'This Freshservice revision already had a write attempt. Check Freshservice before retrying.',
      )
    if (writing.has(lock)) throw Error('Freshservice action already in progress.')
    writing.add(lock)
    try {
      if (!(await this.isCurrent(t))) throw Error('Ticket changed. Sync and review again.')
      // Never retry a write. The inbox records uncertain results for manual verification.
      attempted.add(t.revision)
      if (attempted.size > 4096) attempted.delete(attempted.values().next().value!)
      if (action !== 'send' && action !== 'note') {
        const status = action === 'pending' ? 3 : action === 'close' ? 5 : 4
        const result = z
          .object({ ticket: z.object({ id, status: z.literal(status) }) })
          .parse(await this.request(path, 'PUT', { status })).ticket
        if (String(result.id) !== t.id) throw Error('Freshservice resolve identity mismatch.')
      } else {
        const html = body
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
          .replace(/\r\n?|\n/g, '<br>')
        const result = z
          .object({
            conversation: z.object({
              id,
              ticket_id: id,
              private: action === 'note' ? z.literal(true) : z.literal(false).optional(),
            }),
          })
          .parse(
            await this.request(path + (action === 'note' ? '/notes' : '/reply'), 'POST', {
              body: html,
              ...(action === 'note' ? { private: true } : {}),
            }),
          ).conversation
        if (String(result.ticket_id) !== t.id) throw Error('Freshservice reply identity mismatch.')
      }
    } finally {
      writing.delete(lock)
    }
  }
}
