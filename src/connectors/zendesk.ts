import type { Operation } from '../core/ticketActions'
import { checkAccess } from './access'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Ticket, Message } from '../types'

export function zendeskOrigin(host: string) {
  const match = /^(?:https:\/\/)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.zendesk\.com)\/?$/i.exec(
    host.trim(),
  )
  if (!match) throw Error('Enter your Zendesk HTTPS hostname, for example company.zendesk.com.')
  return 'https://' + match[1].toLowerCase()
}

const secret = z.string().regex(/^[!-~]{1,8192}$/)
const credentials = z.union([
  z.strictObject({ email: z.email().refine((email) => !email.includes(':')), token: secret }),
  z.strictObject({ accessToken: secret }),
])
function authorization(key: string) {
  try {
    const value = credentials.parse(JSON.parse(key))
    return 'accessToken' in value
      ? 'Bearer ' + value.accessToken
      : 'Basic ' + Buffer.from(value.email + '/token:' + value.token).toString('base64')
  } catch {
    throw Error('Connect Zendesk or enter your agent email and API token.')
  }
}

const numericId = z.number().int().positive()
const ticketRow = z.object({
  id: numericId,
  status: z.string(),
  group_id: numericId.nullable(),
  requester_id: numericId,
  subject: z.string().nullish(),
  updated_at: z.iso.datetime({ offset: true }),
  assignee_id: numericId.nullish(),
  generated_timestamp: z.number().int().nullish(),
  custom_status_id: numericId.nullish(),
})
type Row = z.infer<typeof ticketRow>
const comment = z.object({
  id: numericId,
  author_id: z.number().int().nullable(),
  public: z.boolean(),
  created_at: z.iso.datetime({ offset: true }),
  plain_body: z.string().nullish(),
  body: z.string().nullish(),
})
const commentsPage = z.object({
  comments: z.array(comment).max(100),
  users: z
    .array(z.object({ id: z.number().int(), name: z.string().nullish(), role: z.string().nullish() }))
    .optional(),
  meta: z.object({ has_more: z.boolean(), after_cursor: z.string().nullish() }),
})
const searchPage = z.object({ results: z.array(ticketRow).max(100) })
const show = z.object({ ticket: ticketRow })
const update = z.object({
  ticket: z.object({ id: numericId, status: z.string() }),
  audit: z
    .object({
      ticket_id: numericId,
      events: z.array(z.object({ type: z.string(), public: z.boolean().optional() })),
    })
    .optional(),
})
const isOpen = (row: Row) => row.status === 'new' || row.status === 'open'
const group = (row: Row) => (row.group_id === null ? 'unassigned' : String(row.group_id))
function id(value: string) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw Error('Zendesk requires a numeric ticket or group ID.')
  return value
}
const rateLimits = new Map<string, number>()
const pending = new Set<string>()
const attempted = new Set<string>()
const changed = 'Zendesk ticket changed. Sync and review again.'

export class Zendesk {
  private base: string
  private auth: string
  constructor(host: string, key: string) {
    this.base = zendeskOrigin(host)
    this.auth = authorization(key)
  }
  private async request<T>(
    path: string,
    schema: z.ZodType<T>,
    params: Record<string, string> = {},
    body?: object,
  ): Promise<T> {
    if ((rateLimits.get(this.base) ?? 0) > Date.now())
      throw Error('Zendesk rate limit reached. Try again later.')
    const url = new URL('/api/v2/' + path + '.json', this.base)
    url.search = new URLSearchParams(params).toString()
    const response = await fetch(url, {
      headers: {
        Authorization: this.auth,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      ...(body ? { method: 'PUT', body: JSON.stringify(body) } : {}),
    }).catch(() => {
      throw Error('Zendesk request failed. Check the connection and verify any attempted updates.')
    })
    checkAccess(response.status)
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'))
      const wait = Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60
      rateLimits.set(this.base, Math.max(rateLimits.get(this.base) ?? 0, Date.now() + wait * 1000))
      throw Error('Zendesk rate limit reached. Retry in ' + wait + ' seconds.')
    }
    if (response.status === 409) throw Error(changed)
    if (response.status !== 200)
      throw Error('Zendesk returned HTTP ' + response.status + '. Check your account and permissions.')
    try {
      return schema.parse(await response.json())
    } catch {
      throw Error('Invalid Zendesk response. Sync and verify the ticket before retrying.')
    }
  }

  private async search(department: string, status: 'new' | 'open', size: number) {
    const query = 'type:ticket status:' + status + (department ? ' group:' + id(department) : '')
    const { results } = await this.request('search', searchPage, {
      query,
      sort_by: 'updated_at',
      sort_order: 'desc',
      per_page: String(size),
    })
    return results
      .slice(0, size)
      .filter((r) => r.status === status && (!department || group(r) === department))
  }
  async testConnection(department: string): Promise<void> {
    if (department) {
      const result = await this.request(
        'groups/' + id(department),
        z.object({ group: z.object({ id: numericId }) }),
      )
      if (String(result.group.id) !== department) throw Error('Zendesk group mismatch.')
    }
    await this.search(department, 'open', 1)
  }

  private async history(row: Row): Promise<Ticket> {
    const rows = new Map<number, z.infer<typeof comment>>()
    const users = new Map<number, { name?: string | null; role?: string | null }>()
    let cursor: string | undefined
    for (let page = 0; page < 6; page++) {
      const data = await this.request('tickets/' + row.id + '/comments', commentsPage, {
        include: 'users',
        sort: 'created_at',
        'page[size]': '100',
        ...(cursor ? { 'page[after]': cursor } : {}),
      })
      for (const entry of data.comments) {
        if (rows.has(entry.id)) throw Error('Repeated Zendesk comment page.')
        rows.set(entry.id, entry)
      }
      for (const user of data.users ?? []) users.set(user.id, user)
      if (!data.meta.has_more) break
      if (!data.meta.after_cursor || cursor === data.meta.after_cursor || page === 5)
        throw Error('Incomplete Zendesk comment history.')
      cursor = data.meta.after_cursor
    }
    const messages: Message[] = Array.from(rows.values(), (entry) => {
      const author = entry.author_id === null ? undefined : users.get(entry.author_id)
      const customer =
        author?.role === 'end-user' || (!author?.role && entry.author_id === row.requester_id)
      return {
        role: !entry.public ? 'note' : customer ? 'customer' : 'agent',
        text: entry.plain_body?.trim() || entry.body?.trim() || '[Attachment or empty message]',
        at: entry.created_at,
      }
    })
    const revision = createHash('sha256')
      .update(JSON.stringify([this.base, row, [...rows.keys()], messages]))
      .digest('hex')
    return {
      source: 'zendesk',
      id: String(row.id),
      subject: row.subject || '#' + row.id,
      customer: users.get(row.requester_id)?.name || 'Requester #' + row.requester_id,
      department: group(row),
      updatedAt: row.updated_at,
      messages,
      revision,
    }
  }

  async list(department: string, _cached?: ReadonlyMap<string, Ticket>, limit = 25): Promise<Ticket[]> {
    const rows = [
      ...(await this.search(department, 'new', limit)),
      ...(await this.search(department, 'open', limit)),
    ]
    rows.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
    const result: Ticket[] = []
    const seen = new Set<number>()
    for (const row of rows) {
      if (seen.size >= limit) break
      if (seen.has(row.id)) continue
      seen.add(row.id)
      // Search results can lag. Verify the group before requesting private comments.
      const current = await this.metadata(String(row.id))
      if (!isOpen(current) || (department && group(current) !== department)) continue
      const ticket = await this.history(current)
      if (ticket.messages.filter((m) => m.role !== 'note').at(-1)?.role === 'customer')
        result.push(ticket)
    }
    return result
  }

  private async metadata(ticketId: string) {
    const { ticket } = await this.request('tickets/' + id(ticketId), show)
    if (String(ticket.id) !== ticketId) throw Error('Zendesk ticket identity mismatch.')
    return ticket
  }
  private async current(item: Ticket) {
    if (item.source !== 'zendesk') return null
    const row = await this.metadata(item.id)
    if (!isOpen(row) || group(row) !== item.department) return null
    const fresh = await this.history(row)
    return fresh.revision === item.revision ? fresh : null
  }
  async isCurrent(item: Ticket) {
    return !!(await this.current(item))
  }

  async manage(item: Ticket, op: Operation) {
    if (!['pending', 'hold', 'note'].includes(op.kind)) throw Error('Unsupported action.')
    return this.act(item, op.kind as 'pending' | 'hold' | 'note', op.value ?? '')
  }
  async act(
    item: Ticket,
    action: 'send' | 'resolve' | 'pending' | 'hold' | 'note',
    body: string,
  ): Promise<void> {
    if (item.source !== 'zendesk' || !['send', 'resolve', 'pending', 'hold', 'note'].includes(action))
      throw Error('Invalid Zendesk action.')
    if (action === 'send' && (!body.trim() || Buffer.byteLength(body, 'utf8') > 64000))
      throw Error('Zendesk requires a nonempty reply under 64 KB.')
    // Zendesk substitutes ticket placeholders after approval, which can expose private fields.
    if ((action === 'send' || action === 'note') && body.includes('{{'))
      throw Error('Remove Zendesk placeholders before sending.')
    const key = this.base + '/' + id(item.id)
    const version = key + '/' + item.revision
    if (pending.has(key) || attempted.has(version))
      throw Error('Zendesk update already attempted. Check the ticket before retrying.')
    pending.add(key)
    try {
      const latest = await this.current(item)
      if (!latest) throw Error(changed)
      if (
        action === 'send' &&
        latest.messages.filter((m) => m.role !== 'note').at(-1)?.role !== 'customer'
      )
        throw Error('Zendesk ticket is not awaiting a reply.')
      // Never replay an ambiguous write. Zendesk idempotency keys apply to creation only.
      attempted.add(version)
      if (attempted.size > 4096) attempted.delete(attempted.values().next().value!)
      const result = await this.request(
        'tickets/' + item.id,
        update,
        {},
        {
          ticket: {
            safe_update: true,
            updated_stamp: latest.updatedAt,
            ...(['send', 'note'].includes(action)
              ? { comment: { public: action === 'send', body } }
              : { status: action === 'resolve' ? 'solved' : action }),
          },
        },
      )
      if (
        String(result.ticket.id) !== item.id ||
        (['send', 'note'].includes(action)
          ? result.audit?.ticket_id !== result.ticket.id ||
            !result.audit.events.some((e) => e.type === 'Comment' && e.public === (action === 'send'))
          : action === 'resolve'
            ? !['solved', 'closed'].includes(result.ticket.status)
            : result.ticket.status !== action)
      )
        throw Error('Zendesk did not confirm the update. Check it before retrying.')
    } finally {
      pending.delete(key)
    }
  }
}
