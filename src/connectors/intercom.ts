import type { Operation } from '../core/ticketActions'
import { checkAccess } from './access'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Message, Ticket } from '../types'

export function intercomOrigin(host: string) {
  const found = /^(?:https:\/\/)?([a-z0-9][a-z0-9_-]{0,62})(?:\.intercom\.com)?\/?$/i.exec(host.trim())
  if (!found) throw Error('Enter the Intercom workspace ID.')
  return 'https://' + found[1].toLowerCase() + '.intercom.com'
}
const numeric = z.string().regex(/^[1-9]\d*$/)
const stamp = z.number().int().nonnegative().max(8640000000000)
const author = z.object({
  type: z.string(),
  id: z.string().nullish(),
  name: z.string().nullish(),
  email: z.string().nullish(),
})
const text = z.object({
  id: z.string().nullish(),
  body: z.string().nullish(),
  author: author.nullish(),
  redacted: z.boolean().nullish(),
})
const summary = z.object({
  id: numeric,
  state: z.string(),
  team_assignee_id: z.number().int().nullish(),
})
const detail = summary.extend({
  created_at: stamp,
  updated_at: stamp,
  title: z.string().nullish(),
  admin_assignee_id: z.number().int().nullish(),
  source: text.extend({ type: z.string(), subject: z.string().nullish() }),
  contacts: z.object({ contacts: z.array(z.object({ id: z.string() })) }),
  conversation_parts: z.object({
    total_count: z.number().int().nonnegative(),
    conversation_parts: z
      .array(text.extend({ id: z.string(), part_type: z.string(), created_at: stamp }))
      .max(500),
    pages: z.object({ next: z.unknown().optional() }).nullish(),
  }),
})
const me = z.object({ id: numeric, app: z.object({ id_code: z.string() }) })
const department = (r: z.infer<typeof summary>) =>
  r.team_assignee_id ? String(r.team_assignee_id) : 'unassigned'
const iso = (seconds: number) => new Date(seconds * 1000).toISOString()
const pending = new Set<string>()
const attempted = new Set<string>()
const limits = new Map<string, number>()

export class Intercom {
  private host: string
  constructor(
    host: string,
    private key: string,
  ) {
    this.host = intercomOrigin(host)
    if (!/^[!-~]{1,8192}$/.test(key)) throw Error('Enter the Intercom private app access token.')
  }
  private async request<T>(path: string, schema: z.ZodType<T>, body?: object): Promise<T> {
    if ((limits.get(this.host) ?? 0) > Date.now())
      throw Error('Intercom rate limit reached. Try again later.')
    // The workspace hostname is an account identifier only. Never send a token there.
    const response = await fetch('https://api.intercom.io/' + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Intercom-Version': '2.19',
        Authorization: 'Bearer ' + this.key,
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    }).catch(() => {
      throw Error('Intercom request failed. Check the conversation before retrying.')
    })
    checkAccess(response.status)
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'))
      limits.set(
        this.host,
        Date.now() + 1000 * (Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60),
      )
      throw Error('Intercom rate limit reached. Try again later.')
    }
    if (response.status !== 200)
      throw Error('Intercom returned HTTP ' + response.status + '. Check your access and permissions.')
    try {
      return schema.parse(await response.json())
    } catch {
      throw Error('Invalid Intercom response. Check the conversation before retrying.')
    }
  }

  private async admin() {
    const account = await this.request('me', me)
    if (intercomOrigin(account.app.id_code) !== this.host)
      throw Error('Intercom token belongs to another workspace.')
    return account.id
  }
  private async search(team: string, limit: number) {
    const value: Array<{ field: string; operator: string; value: boolean | number }> = [
      { field: 'open', operator: '=', value: true },
    ]
    if (team) {
      if (!numeric.safeParse(team).success || !Number.isSafeInteger(Number(team)))
        throw Error('Enter a numeric Intercom team ID.')
      value.push({ field: 'team_assignee_id', operator: '=', value: Number(team) })
    }
    const result = await this.request(
      'conversations/search',
      z.object({ conversations: z.array(summary).max(100) }),
      { query: { operator: 'AND', value }, pagination: { per_page: limit } },
    )
    return result.conversations
      .slice(0, limit)
      .filter((r) => r.state === 'open' && (!team || team === department(r)))
  }
  async testConnection(team: string): Promise<void> {
    await this.admin()
    await this.search(team, 1)
  }

  private async read(id: string, team: string): Promise<Ticket | null> {
    if (!numeric.safeParse(id).success) throw Error('Invalid Intercom conversation ID.')
    const row = await this.request(
      'conversations/' + id + '?display_as=plaintext&page=1&per_page=500',
      detail,
    )
    if (row.id !== id) throw Error('Intercom conversation identity mismatch.')
    if (row.state !== 'open' || (team && team !== department(row))) return null
    const parts = row.conversation_parts
    if (parts.pages?.next || parts.total_count !== parts.conversation_parts.length)
      throw Error('Incomplete Intercom conversation history.')
    const messages: Message[] = []
    let customer = ''
    const append = (entry: z.infer<typeof text>, kind: string, at: number) => {
      const isContact = ['user', 'lead', 'contact', 'visitor'].includes(entry.author?.type ?? '')
      const role = kind === 'comment' ? (isContact ? 'customer' : 'agent') : 'note'
      if (role === 'customer')
        customer = entry.author?.name || entry.author?.email || entry.author?.id || ''
      messages.push({
        role,
        text: entry.redacted ? '[Redacted]' : entry.body?.trim() || '[Attachment or empty message]',
        at: iso(at),
      })
    }
    append(row.source, row.source.type === 'note' ? 'note' : 'comment', row.created_at)
    for (const entry of parts.conversation_parts) {
      if (!entry.body && !entry.redacted && !['note', 'comment'].includes(entry.part_type)) continue
      append(entry, entry.part_type, entry.created_at)
    }
    if (messages.filter((m) => m.role !== 'note').at(-1)?.role !== 'customer') return null
    return {
      source: 'intercom',
      id,
      department: department(row),
      messages,
      updatedAt: iso(row.updated_at),
      subject: row.title || row.source.subject || 'Conversation #' + id,
      customer: customer || 'Intercom contact',
      revision: createHash('sha256')
        .update(JSON.stringify([this.host, row]))
        .digest('hex'),
    }
  }

  async list(team: string, _cached?: ReadonlyMap<string, Ticket>, limit = 25): Promise<Ticket[]> {
    await this.admin()
    const result: Ticket[] = []
    const seen = new Set<string>()
    for (const row of await this.search(team, limit)) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      const current = await this.read(row.id, team)
      if (current) result.push(current)
    }
    return result
  }
  async isCurrent(item: Ticket) {
    if (item.source !== 'intercom') return false
    await this.admin()
    return (await this.read(item.id, item.department))?.revision === item.revision
  }

  async manage(item: Ticket, op: Operation) {
    if (!['postpone'].includes(op.kind)) throw Error('Unsupported action.')
    return this.act(item, op.kind as 'postpone', op.until!)
  }
  async act(item: Ticket, action: 'send' | 'resolve' | 'postpone', body: string): Promise<void> {
    if (item.source !== 'intercom' || !['send', 'resolve', 'postpone'].includes(action))
      throw Error('Invalid Intercom action.')
    if (action === 'send' && !body.trim()) throw Error('A reply cannot be empty.')
    const key = this.host + '/' + item.id
    if (pending.has(key) || attempted.has(item.revision))
      throw Error('Intercom update already attempted.')
    pending.add(key)
    try {
      const admin_id = await this.admin()
      const fresh = await this.read(item.id, item.department)
      if (!fresh || fresh.revision !== item.revision)
        throw Error('Intercom conversation changed. Sync and review again.')
      // Updates do not accept a revision precondition. Do not retry an uncertain POST.
      attempted.add(item.revision)
      if (attempted.size > 4096) attempted.delete(attempted.values().next().value!)
      const send = action === 'send'
      const result = await this.request(
        'conversations/' + item.id + (send ? '/reply' : '/parts'),
        z.object({ id: numeric, state: z.string() }),
        {
          type: 'admin',
          admin_id,
          message_type: send ? 'comment' : action === 'postpone' ? 'snoozed' : 'close',
          ...(action === 'postpone' ? { snoozed_until: Math.floor(Date.parse(body) / 1000) } : {}),
          ...(send ? { body } : {}),
        },
      )
      if (
        result.id !== item.id ||
        (!send && result.state !== (action === 'postpone' ? 'snoozed' : 'closed'))
      )
        throw Error('Intercom did not confirm the update. Verify it manually.')
    } finally {
      pending.delete(key)
    }
  }
}
