import type { Operation } from '../core/ticketActions'
import { checkAccess } from './access'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Message, Ticket } from '../types'

const numeric = z.number().int().positive()
const timestamp = z.iso.datetime({ offset: true })
const secret = z.string().regex(/^[!-~]{1,8192}$/)
const credentials = z.strictObject({ clientId: secret, clientSecret: secret })
const token = z.object({ access_token: secret, expires_in: numeric })
const row = z.object({
  id: numeric,
  mailboxId: numeric,
  status: z.string(),
  state: z.string(),
  type: z.string(),
})
const details = row.extend({
  number: numeric.optional(),
  subject: z.string().nullish(),
  createdAt: timestamp,
  userUpdatedAt: timestamp.nullish(),
  primaryCustomer: z.object({ id: numeric, email: z.string().nullish() }),
  assignee: z.object({ id: numeric }).nullish(),
})
const thread = z.object({
  id: numeric,
  type: z.string(),
  state: z.string(),
  body: z.string().nullish(),
  createdAt: timestamp,
  customer: z.object({ id: numeric }).nullish(),
  createdBy: z.object({ id: numeric, type: z.string() }).nullish(),
})
const threads = z.object({
  _embedded: z.object({ threads: z.array(thread).max(100) }),
  page: z.object({
    totalPages: z.number().int().nonnegative(),
    totalElements: z.number().int().nonnegative(),
  }),
})
const pending = new Set<string>()
const attempted = new Set<string>()
const limits = new Map<string, number>()
export function helpScoutOrigin(host: string) {
  const found = /^(?:https:\/\/)?([1-9]\d*)(?:\.helpscout\.com)?\/?$/i.exec(host.trim())
  if (!found || !Number.isSafeInteger(Number(found[1])))
    throw Error('Enter a numeric Help Scout mailbox ID.')
  return 'https://' + found[1] + '.helpscout.com'
}
function plain(body: string) {
  return body
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .trim()
}

export class HelpScout {
  private mailbox: string
  private creds: z.infer<typeof credentials>
  private session?: { access: string; until: number }
  constructor(host: string, key: string) {
    this.mailbox = new URL(helpScoutOrigin(host)).hostname.split('.')[0]
    try {
      this.creds = credentials.parse(JSON.parse(key))
    } catch {
      throw Error('Enter the Help Scout app client ID and client secret.')
    }
  }

  private async request(path: string, options: RequestInit, expected: number) {
    if ((limits.get(this.mailbox) ?? 0) > Date.now())
      throw Error('Help Scout rate limit reached. Try again later.')
    const response = await fetch('https://api.helpscout.net/' + path, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
    }).catch(() => {
      throw Error('Help Scout request failed. Check the conversation before retrying.')
    })
    if (response.status === 401) this.session = undefined
    checkAccess(response.status)
    if (response.status === 429) {
      const seconds = Number(
        response.headers.get('retry-after') ?? response.headers.get('x-ratelimit-retry-after'),
      )
      limits.set(
        this.mailbox,
        Date.now() + 1000 * (Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60),
      )
      throw Error('Help Scout rate limit reached. Try again later.')
    }
    if (response.status !== expected)
      throw Error(
        'Help Scout returned HTTP ' + response.status + '. Check your access and the conversation.',
      )
    return response
  }
  private async parse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    try {
      return schema.parse(await response.json())
    } catch {
      throw Error('Invalid Help Scout response. Check your account and the conversation.')
    }
  }
  private async headers() {
    if (!this.session || this.session.until <= Date.now()) {
      const start = Date.now()
      const response = await this.request(
        'v2/oauth2/token',
        {
          method: 'POST',
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: this.creds.clientId,
            client_secret: this.creds.clientSecret,
          }),
        },
        200,
      )
      const grant = await this.parse(response, token)
      this.session = { access: grant.access_token, until: start + (grant.expires_in - 60) * 1000 }
    }
    return {
      Authorization: 'Bearer ' + this.session.access,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }
  }
  private async get<T>(path: string, schema: z.ZodType<T>) {
    return this.parse(await this.request(path, { headers: await this.headers() }, 200), schema)
  }
  private async inbox(department: string) {
    if (department) throw Error('Leave the department blank for Help Scout.')
    const result = await this.get('v2/mailboxes/' + this.mailbox, z.object({ id: numeric }))
    if (String(result.id) !== this.mailbox) throw Error('Unexpected Help Scout mailbox.')
  }
  async testConnection(department: string): Promise<void> {
    await this.inbox(department)
  }
  private eligible(r: z.infer<typeof row>) {
    return (
      String(r.mailboxId) === this.mailbox &&
      r.status === 'active' &&
      r.state === 'published' &&
      r.type === 'email'
    )
  }
  private async read(id: string): Promise<{ ticket: Ticket; customer: number } | null> {
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
      throw Error('Invalid Help Scout conversation ID.')
    const path = 'v2/conversations/' + id
    const conversation = await this.get(path, details)
    if (String(conversation.id) !== id) throw Error('Help Scout conversation identity mismatch.')
    if (!this.eligible(conversation)) return null
    const entries = new Map<number, z.infer<typeof thread>>()
    for (let page = 1; page <= 10; page++) {
      const data = await this.get(path + '/threads?page=' + page, threads)
      for (const entry of data._embedded.threads) {
        if (entries.has(entry.id)) throw Error('Repeated Help Scout thread page.')
        entries.set(entry.id, entry)
      }
      if (page >= data.page.totalPages) {
        if (entries.size !== data.page.totalElements) throw Error('Incomplete Help Scout conversation.')
        break
      }
      if (page === 10) throw Error('Help Scout conversation exceeds the import limit.')
    }
    const ordered = [...entries.values()].reverse()
    const messages: Message[] = []
    for (const entry of ordered) {
      if (entry.state === 'draft') return null
      if (entry.state !== 'published' || entry.type === 'lineitem') continue
      const role = entry.type === 'customer' ? 'customer' : entry.type === 'note' ? 'note' : 'agent'
      messages.push({
        role,
        text: plain(entry.body ?? '') || '[Attachment or empty message]',
        at: entry.createdAt,
      })
    }
    const last = ordered
      .filter((e) => e.state === 'published' && !['lineitem', 'note'].includes(e.type))
      .at(-1)
    if (last?.type !== 'customer') return null
    // Do not redirect a reply to the primary customer when another contact wrote last.
    const sender = last.createdBy?.type === 'customer' ? last.createdBy.id : last.customer?.id
    if (sender !== conversation.primaryCustomer.id) return null
    return {
      customer: sender,
      ticket: {
        source: 'helpscout',
        conversationNumber: conversation.number,
        department: this.mailbox,
        id,
        customer: conversation.primaryCustomer.email || 'Customer #' + sender,
        subject: conversation.subject || 'Conversation #' + id,
        updatedAt: ordered.at(-1)?.createdAt ?? conversation.createdAt,
        messages,
        revision: createHash('sha256')
          .update(JSON.stringify([conversation, ordered]))
          .digest('hex'),
      },
    }
  }
  async list(department: string, _cached?: ReadonlyMap<string, Ticket>, limit = 25): Promise<Ticket[]> {
    await this.inbox(department)
    const tickets: Ticket[] = []
    const ids = new Set<string>()
    for (let page = 1; page <= 5 && ids.size < limit; page++) {
      const result = await this.get(
        'v3/conversations?inboxId=' +
          this.mailbox +
          '&status=active&sortField=modifiedAt&sortOrder=desc' +
          (page === 1 ? '' : '&page=' + page),
        z.object({
          _embedded: z.object({ conversations: z.array(row).max(100) }),
          page: z.object({ totalPages: z.number().int() }).optional(),
        }),
      )
      for (const r of result._embedded.conversations) if (this.eligible(r)) ids.add(String(r.id))
      if (limit <= 25 || page >= (result.page?.totalPages ?? 1)) break
    }
    for (const id of [...ids].slice(0, limit)) {
      const fresh = await this.read(id)
      if (fresh) tickets.push(fresh.ticket)
    }
    return tickets
  }
  async isCurrent(item: Ticket) {
    if (item.source !== 'helpscout' || item.department !== this.mailbox) return false
    return (await this.read(item.id))?.ticket.revision === item.revision
  }

  async manage(item: Ticket, op: Operation) {
    if (!['pending'].includes(op.kind)) throw Error('Unsupported action.')
    return this.act(item, op.kind as 'pending', op.value ?? '')
  }
  async act(item: Ticket, action: 'send' | 'resolve' | 'pending', body: string): Promise<void> {
    if (
      item.source !== 'helpscout' ||
      item.department !== this.mailbox ||
      !['send', 'resolve', 'pending'].includes(action)
    )
      throw Error('Invalid Help Scout action.')
    if (action === 'send' && !body.trim()) throw Error('A reply cannot be empty.')
    const key = this.mailbox + '/' + item.id
    if (pending.has(key) || attempted.has(item.revision))
      throw Error('Help Scout update already attempted.')
    pending.add(key)
    try {
      const latest = await this.read(item.id)
      if (!latest || latest.ticket.revision !== item.revision)
        throw Error('Help Scout conversation changed. Sync and review again.')
      const send = action === 'send'
      const headers = await this.headers()
      // The API has no documented revision precondition. Do not retry an uncertain write.
      attempted.add(item.revision)
      if (attempted.size > 4096) attempted.delete(attempted.values().next().value!)
      await this.request(
        'v2/conversations/' + item.id + (send ? '/reply' : ''),
        {
          method: send ? 'POST' : 'PATCH',
          headers,
          body: JSON.stringify(
            send
              ? { customer: { id: latest.customer }, draft: false, text: body }
              : { op: 'replace', path: '/status', value: action === 'pending' ? 'pending' : 'closed' },
          ),
        },
        send ? 201 : 204,
      )
    } finally {
      pending.delete(key)
    }
  }
}
