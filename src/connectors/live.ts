import type { Operation, ActionName, Options } from '../core/ticketActions'
import { checkAccess } from './access'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Message, Ticket } from '../types'
import { withMcp, type Gateway } from './mcp'

const id = z.string().regex(/^[A-Za-z0-9_-]+$/)
const metadata = z.object({
  id,
  status: z.string(),
  subject: z.string().nullish(),
  departmentid: id,
  owner_email: z.string().nullish(),
  owner_name: z.string().nullish(),
  date_changed: z.string(),
  agentid: z.string().nullish(),
  code: z.string(),
  last_activity: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
})
const group = z.object({
  id,
  type: z.string(),
  status: z.string().nullish(),
  messages: z.array(
    z.object({
      id,
      type: z.string(),
      message: z.string().nullish(),
      format: z.string().nullish(),
      datecreated: z.string(),
      userid: z.string().nullish(),
      visibility: z.string().nullish(),
    }),
  ),
})

export function origin(host: string) {
  const url = new URL(host.includes('://') ? host : 'https://' + host)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error('Enter only the HTTPS LiveAgent hostname.')
  return url.origin
}

function ticket(data: Omit<Ticket, 'source' | 'revision'>, context: unknown): Ticket {
  const revision = createHash('sha256')
    .update(JSON.stringify([data, context]))
    .digest('hex')
  return { ...data, source: 'liveagent', revision }
}

function plain(text: string, format?: string | null) {
  if (format !== 'H' && format !== 'Y') return text
  return text
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .trim()
}

class NoLongerOpen extends Error {}
const actionable = (status: string) => ['N', 'C'].includes(status)

export class LiveAgent {
  private base: string
  private useMcp = process.env.LIVEAGENT_MCP_READ === '1'
  constructor(
    host: string,
    private key: string,
    private mcp?: { endpoint: string; token: string },
  ) {
    this.base = origin(host)
    if (!key && mcp) this.useMcp = true
  }

  private gateway<T>(run: (g: Gateway) => Promise<T>) {
    return withMcp(this.base, run, this.mcp)
  }
  private async request(path: string, params: Record<string, string> = {}) {
    if (!this.key.trim()) throw Error('LiveAgent API key required.')
    const url = new URL('/api/v3/' + path, this.base)
    url.search = new URLSearchParams(params).toString()
    const result = await fetch(url, {
      headers: { apikey: this.key, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
    })
    checkAccess(result.status)
    if (![200, 206].includes(result.status)) throw Error('LiveAgent returned HTTP ' + result.status)
    return result.json() as Promise<unknown>
  }

  private async restGet(ticketId: string): Promise<Ticket> {
    const path = 'tickets/' + id.parse(ticketId)
    const row = metadata.parse(await this.request(path))
    if (row.id !== ticketId) throw Error('LiveAgent ticket identity mismatch.')
    if (!actionable(row.status)) throw new NoLongerOpen('This ticket is no longer new or open.')
    const groups = new Map<string, z.infer<typeof group>>()
    for (let page = 1; page <= 6; page++) {
      const rows = z
        .array(group)
        .max(100)
        .parse(
          await this.request(path + '/messages', {
            _page: String(page),
            _perPage: '100',
            includeQuotedMessages: 'false',
            _sortDir: 'ASC',
          }),
        )
      for (const g of rows) {
        if (groups.has(g.id)) throw Error('Repeated LiveAgent message page.')
        groups.set(g.id, g)
      }
      if (rows.length < 100) break
      if (page === 6) throw Error('LiveAgent conversation exceeds the import limit.')
    }
    const messages: Message[] = []
    for (const g of groups.values()) {
      for (const m of g.messages) {
        if (!['M', 'Y', 'N', 'I'].includes(m.type) || !m.message?.trim()) continue
        // Unknown channel direction and private content must never look like a customer request.
        const privatePart = ['N', 'I'].includes(m.type) || m.visibility != null
        const role = privatePart
          ? 'note'
          : g.type === '4'
            ? 'agent'
            : ['3', '5', 'M'].includes(g.type)
              ? 'customer'
              : 'note'
        messages.push({
          role,
          text: plain(m.message, m.format),
          at: m.datecreated,
        })
      }
    }
    messages.sort((a, b) => a.at!.localeCompare(b.at!))
    return ticket(
      {
        id: row.id,
        subject: row.subject || row.code,
        customer: row.owner_email || row.owner_name || row.code,
        updatedAt: row.date_changed,
        department: row.departmentid,
        messages,
      },
      [this.base, row, [...groups.values()]],
    )
  }

  private async recent(department: string, status: 'N' | 'C', size: number, pageNumber = 1) {
    const filters = [['status', 'E', status]]
    if (department) filters.push(['departmentid', 'E', department])
    const page = z
      .array(metadata)
      .max(size)
      .parse(
        await this.request('tickets', {
          _page: String(pageNumber),
          _perPage: String(size),
          _sortField: 'date_changed',
          _sortDir: 'DESC',
          _filters: JSON.stringify(filters),
        }),
      )
    if (page.some((r) => r.status !== status || (department && r.departmentid !== department)))
      throw Error('LiveAgent returned tickets outside the requested filters.')
    return page
  }

  async departments() {
    if (this.useMcp) return this.gateway((g) => g.departments())
    const entries = new Map<string, string>()
    const schema = z
      .array(z.object({ department_id: id, name: z.string().trim().min(1).max(512) }))
      .max(100)
    for (let page = 1; page <= 100; page++) {
      const rows = schema.parse(
        await this.request('departments', { _page: String(page), _perPage: '100' }),
      )
      const before = entries.size
      for (const row of rows) entries.set(row.department_id, row.name)
      if (rows.length < 100) return [...entries].map(([id, name]) => ({ id, name }))
      if (before === entries.size) break
    }
    throw Error('Incomplete LiveAgent department list.')
  }

  async testConnection(department: string): Promise<void> {
    if (department) id.parse(department)
    if (this.useMcp) {
      await this.gateway((gateway) => gateway.search(department, 1))
    } else {
      await this.recent(department, 'N', 1)
    }
  }

  // List metadata first. Reading every history would consume two or more MCP calls per row.
  async list(
    department: string,
    cached: ReadonlyMap<string, Ticket> = new Map(),
    limit = 10000,
    progress?: (n: number) => void,
  ): Promise<Ticket[]> {
    if (department) id.parse(department)
    z.number().int().min(1).max(10000).parse(limit)
    const result = new Map<string, Ticket>()
    const add = (data: Pick<Ticket, 'id' | 'department' | 'updatedAt' | 'subject' | 'customer'>) => {
      id.parse(data.id)
      if (!data.updatedAt || !data.department || (department && data.department !== department))
        throw Error('Unexpected LiveAgent ticket scope.')
      const old = cached.get(data.id)
      const same =
        old?.source === 'liveagent' &&
        old.department === data.department &&
        old.updatedAt === data.updatedAt
      result.set(
        data.id,
        same ? old : ticket({ ...data, summaryOnly: true, messages: [] }, [this.base, 'summary']),
      )
    }
    if (this.useMcp) {
      await this.gateway(async (gateway) => {
        for (const entry of await gateway.search(department, limit, progress)) {
          if (!['new', 'open'].includes(entry.status ?? ''))
            throw Error('Unexpected LiveAgent ticket status.')
          add({
            id: entry.id,
            department: entry.departmentId ?? '',
            updatedAt: entry.lastActivityAt ?? '',
            subject: entry.subject || entry.code || entry.id,
            customer: entry.contactEmail || entry.code || entry.id,
          })
        }
      })
    } else {
      for (const status of ['N', 'C'] as const) {
        const size = Math.min(100, limit)
        for (let page = 1; result.size < limit; page++) {
          const rows = await this.recent(department, status, size, page)
          const before = result.size
          for (const row of rows) {
            add({
              id: row.id,
              subject: row.subject || row.code,
              customer: row.owner_email || row.owner_name || row.code,
              updatedAt: row.date_changed,
              department: row.departmentid,
            })
            if (result.size === limit) break
          }
          progress?.(result.size)
          if (rows.length < size) break
          if (result.size === before || page >= 150)
            throw Error('LiveAgent returned repeated ticket pages.')
        }
      }
    }
    return [...result.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  loadConversation(ticketId: string) {
    return this.get(ticketId)
  }

  private async mcpGet(gateway: Gateway, ticketId: string) {
    const row = await gateway.metadata(id.parse(ticketId))
    if (!['new', 'open'].includes(row.status))
      throw new NoLongerOpen('This ticket is no longer new or open.')
    const history = await gateway.history(row.id)
    return ticket(
      {
        id: row.id,
        subject: row.subject || row.code,
        customer: row.contactEmail || row.code,
        updatedAt: row.lastActivityAt,
        department: row.departmentId,
        messages: history.map((m) => ({
          text: m.text || '[Attachment or empty message]',
          at: m.createdAt,
          role: m.type === 'note' ? 'note' : m.author === 'customer' ? 'customer' : 'agent',
        })),
      },
      [this.base, row, history],
    )
  }

  async get(ticketId: string): Promise<Ticket> {
    return this.useMcp ? this.gateway((g) => this.mcpGet(g, ticketId)) : this.restGet(ticketId)
  }

  async isCurrent(item: Ticket) {
    try {
      const latest = await this.get(item.id)
      return latest.department === item.department && latest.revision === item.revision
    } catch (error) {
      if (error instanceof NoLongerOpen) return false
      throw error
    }
  }
  private stamp(row: Awaited<ReturnType<Gateway['metadata']>>) {
    return createHash('sha256').update(JSON.stringify(row)).digest('hex')
  }
  async options(item: Ticket, names: ActionName[], completed: boolean): Promise<Options> {
    return this.gateway(async (g) => {
      const actions = await g.supported(names)
      if (!completed) return { actions }
      const row = await g.metadata(id.parse(item.id))
      if (row.departmentId !== item.department || ['new', 'open'].includes(row.status))
        throw Error('Ticket changed. Sync again.')
      return { actions, stamp: this.stamp(row) }
    })
  }
  async agents() {
    return this.gateway((g) => g.agents())
  }
  async manage(item: Ticket, op: Operation, stamp?: string) {
    if (item.source !== 'liveagent') throw Error('Wrong connector.')
    await this.gateway(async (g) => {
      const row = await g.metadata(id.parse(item.id))
      if (row.departmentId !== item.department) throw Error('Department changed.')
      if (['reopen', 'notSpam', 'restore'].includes(op.kind)) {
        if (!stamp || stamp !== this.stamp(row) || ['new', 'open'].includes(row.status))
          throw Error('Ticket changed. Refresh first.')
      } else {
        const fresh = this.useMcp ? await this.mcpGet(g, item.id) : await this.restGet(item.id)
        if (fresh.revision !== item.revision || !['new', 'open'].includes(row.status))
          throw Error('Ticket changed. Sync again.')
      }
      await g.manage(item.id, op)
    })
  }
  async act(item: Ticket, action: 'send' | 'resolve', body: string): Promise<void> {
    if (item.source !== 'liveagent' || !['send', 'resolve'].includes(action))
      throw Error('Invalid LiveAgent action.')
    if (action === 'send' && !body.trim()) throw Error('A reply cannot be empty.')
    // REST v3 PUT status=R can notify the customer. POST /tickets creates a ticket.
    // Never use either endpoint as a substitute for MCP's explicit actions.
    await this.gateway(async (gateway) => {
      await gateway.checkAction(action)
      const row = await gateway.metadata(id.parse(item.id))
      const fresh = this.useMcp ? await this.mcpGet(gateway, item.id) : await this.restGet(item.id)
      if (
        fresh.revision !== item.revision ||
        row.departmentId !== fresh.department ||
        !['new', 'open'].includes(row.status)
      )
        throw Error('Ticket changed. Sync and review again.')
      if (
        action === 'send' &&
        (row.channel !== 'email' ||
          fresh.messages.filter((m) => m.role !== 'note').at(-1)?.role !== 'customer')
      )
        throw Error('Reply requires an email ticket awaiting an agent response.')
      await gateway.execute(item.id, action, body)
    })
  }
}

function skipClosed(error: unknown) {
  if (error instanceof NoLongerOpen) return null
  throw error
}
