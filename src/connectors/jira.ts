import type { Operation } from '../core/ticketActions'
import { checkAccess } from './access'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Ticket, Message } from '../types'

// https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/
const numberId = z.string().regex(/^[1-9]\d{0,18}$/)
const timestamp = z.object({ epochMillis: z.number().int().nonnegative() })
const requestRow = z.object({
  issueId: numberId,
  issueKey: z.string(),
  serviceDeskId: numberId,
  createdDate: timestamp,
  currentStatus: z.object({ status: z.string(), statusCategory: z.string(), statusDate: timestamp }),
  reporter: z.object({
    accountId: z.string().min(1),
    displayName: z.string().optional(),
    emailAddress: z.string().optional(),
  }),
  requestFieldValues: z.array(z.object({ fieldId: z.string(), value: z.unknown() })),
})
const comment = z.object({
  id: numberId,
  public: z.boolean(),
  author: z.object({ accountId: z.string().min(1) }),
  body: z.string(),
  created: timestamp,
})
const commentPage = z.object({
  values: z.array(comment).max(100),
  start: z.number().int(),
  isLastPage: z.boolean(),
})
const transition = z.object({
  id: numberId,
  name: z.string(),
  hasScreen: z.boolean().optional(),
  isAvailable: z.boolean().optional(),
  to: z.object({ name: z.string(), statusCategory: z.object({ key: z.string() }) }),
  fields: z.record(z.string(), z.object({ required: z.boolean() })).optional(),
})
const pending = new Set<string>()
const attempted = new Set<string>()
const limited = new Map<string, number>()
class NotARequest extends Error {}
const jsm = '/rest/servicedeskapi/'
function desk(department: string) {
  if (!/^[1-9]\d{0,9}$/.test(department) || Number(department) > 2147483647)
    throw Error('Enter the numeric Jira service desk ID.')
  return department
}

export function jiraOrigin(host: string) {
  const match = /^(?:https:\/\/)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net)\/?$/i.exec(
    host.trim(),
  )
  if (!match) throw Error('Enter your HTTPS subdomain.atlassian.net hostname.')
  return 'https://' + match[1].toLowerCase()
}

export class Jira {
  private base: string
  private auth: string
  constructor(host: string, key: string) {
    this.base = jiraOrigin(host)
    try {
      const { email, token } = z
        .strictObject({
          email: z.email().refine((e) => !e.includes(':')),
          token: z.string().regex(/^[!-~]{1,8192}$/),
        })
        .parse(JSON.parse(key))
      this.auth = 'Basic ' + Buffer.from(email + ':' + token).toString('base64')
    } catch {
      throw Error('Enter the Jira agent email and API token.')
    }
  }

  private async request(path: string, body?: object, expected = 200): Promise<unknown> {
    if ((limited.get(this.base) ?? 0) > Date.now())
      throw Error('Jira rate limit reached. Try again later.')
    const response = await fetch(new URL(path, this.base), {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: this.auth,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      body: body ? JSON.stringify(body) : undefined,
    })
    checkAccess(response.status)
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'))
      const wait = Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60
      limited.set(this.base, Math.max(limited.get(this.base) ?? 0, Date.now() + wait * 1000))
      throw Error('Jira rate limit reached. Retry in ' + wait + ' seconds.')
    }
    if (response.status === 404 && !body && /^\/rest\/servicedeskapi\/request\/\d+$/.test(path))
      throw new NotARequest('Jira request unavailable. Check access.')
    if (response.status !== expected)
      throw Error('Jira returned HTTP ' + response.status + '. Verify access and any attempted updates.')
    return expected === 204 ? null : response.json()
  }

  async testConnection(department: string) {
    // The request API also accepts customers. The queues endpoint requires desk agent access.
    z.object({ values: z.array(z.unknown()) }).parse(
      await this.request(jsm + 'servicedesk/' + desk(department) + '/queue?limit=1'),
    )
  }

  private async read(key: string, department: string): Promise<Ticket | undefined> {
    const path = jsm + 'request/' + numberId.parse(key)
    const row = requestRow.parse(await this.request(path))
    if (row.issueId !== key) throw Error('Jira request identity mismatch.')
    if (
      row.serviceDeskId !== department ||
      !['NEW', 'INDETERMINATE'].includes(row.currentStatus.statusCategory)
    )
      return
    const history: z.infer<typeof comment>[] = []
    const seen = new Set<string>()
    for (let page = 0; page < 12; page++) {
      const data = commentPage.parse(
        await this.request(path + '/comment?public=true&internal=true&limit=50&start=' + history.length),
      )
      if (data.start !== history.length) throw Error('Inconsistent Jira comment pagination.')
      for (const entry of data.values) {
        if (seen.has(entry.id)) throw Error('Repeated Jira comment.')
        seen.add(entry.id)
        history.push(entry)
      }
      if (data.isLastPage) break
      if (!data.values.length || page === 11) throw Error('Incomplete Jira comment history.')
    }
    history.sort(
      (a, b) =>
        a.created.epochMillis - b.created.epochMillis ||
        a.id.length - b.id.length ||
        a.id.localeCompare(b.id),
    )
    const field = (id: string) => {
      const value = row.requestFieldValues.find((f) => f.fieldId === id)?.value
      return typeof value === 'string' ? value : undefined
    }
    const subject = field('summary') || row.issueKey
    const messages: Message[] = [
      {
        role: 'customer',
        text: field('description') || subject,
        at: new Date(row.createdDate.epochMillis).toISOString(),
      },
    ]
    for (const entry of history) {
      messages.push({
        role: !entry.public
          ? 'note'
          : entry.author.accountId === row.reporter.accountId
            ? 'customer'
            : 'agent',
        text: entry.body || '[Attachment or empty message]',
        at: new Date(entry.created.epochMillis).toISOString(),
      })
    }
    // A public comment from a participant or an unknown agent must not trigger an automatic follow-up.
    if (messages.filter((m) => m.role !== 'note').at(-1)?.role !== 'customer') return
    const updated = Math.max(
      row.currentStatus.statusDate.epochMillis,
      row.createdDate.epochMillis,
      history.at(-1)?.created.epochMillis ?? 0,
    )
    return {
      id: key,
      issueKey: row.issueKey,
      department,
      source: 'jira',
      subject,
      customer: row.reporter.emailAddress || row.reporter.displayName || row.reporter.accountId,
      updatedAt: new Date(updated).toISOString(),
      messages,
      revision: createHash('sha256')
        .update(JSON.stringify([this.base, row, history]))
        .digest('hex'),
    }
  }

  async list(department: string, _cached?: ReadonlyMap<string, Ticket>, limit = 25): Promise<Ticket[]> {
    await this.testConnection(department)
    // JSM's customer list defaults to the caller's own requests. Use the verified
    // desk project for agent-wide discovery, then recheck desk and status before comments.
    const project = z
      .object({ id: numberId, projectId: numberId })
      .parse(await this.request(jsm + 'servicedesk/' + department))
    if (project.id !== department) throw Error('Jira service desk mismatch.')
    const params = new URLSearchParams({
      jql:
        'project = ' +
        project.projectId +
        ' AND resolution IS EMPTY AND statusCategory != Done ORDER BY updated DESC',
      maxResults: String(limit),
      fields: 'id',
    })
    const page = z
      .object({ issues: z.array(z.object({ id: numberId })).max(limit) })
      .parse(await this.request('/rest/api/3/search/jql?' + params))
    const items: Ticket[] = []
    for (const key of new Set(page.issues.map((r) => r.id))) {
      // A project may also contain work items without a customer request.
      const ticket = await this.read(key, department).catch((error) => {
        if (error instanceof NotARequest) return
        throw error
      })
      if (ticket) items.push(ticket)
    }
    return items
  }

  async isCurrent(item: Ticket) {
    if (item.source !== 'jira') return false
    numberId.parse(item.id)
    await this.testConnection(item.department)
    const fresh = await this.read(item.id, item.department)
    return !!fresh && fresh.revision === item.revision
  }

  private async resolveId(path: string) {
    const data = z
      .object({ transitions: z.array(transition) })
      .parse(await this.request(path + '?expand=transitions.fields'))
    const candidates = data.transitions.filter(
      (t) =>
        /^resolve(?: issue| request| ticket)?$|^resolved$/i.test(t.name) ||
        /^resolved$/i.test(t.to.name),
    )
    const [target] = candidates
    if (
      candidates.length !== 1 ||
      !/^resolve(?: issue| request| ticket)?$|^resolved$/i.test(target.name) ||
      !/^resolved$/i.test(target.to.name) ||
      target.to.statusCategory.key !== 'done' ||
      target.hasScreen !== false ||
      target.isAvailable === false ||
      Object.values(target.fields ?? {}).some((f) => f.required)
    )
      throw Error('No single safe Resolve transition. Resolve this request in Jira.')
    return target.id
  }

  async manage(item: Ticket, op: Operation) {
    if (!['note'].includes(op.kind)) throw Error('Unsupported action.')
    return this.act(item, op.kind as 'note', op.value ?? '')
  }
  async act(item: Ticket, action: 'send' | 'resolve' | 'note', body: string): Promise<void> {
    if (item.source !== 'jira' || !['send', 'resolve', 'note'].includes(action))
      throw Error('Invalid Jira action.')
    if (action === 'send' && (!body.trim() || body.length > 32767))
      throw Error('Jira requires a nonempty reply of at most 32767 characters.')
    const key = this.base + '/' + numberId.parse(item.id)
    const version = key + '/' + item.revision
    if (pending.has(key) || attempted.has(version))
      throw Error('Jira update already attempted. Check the request.')
    pending.add(key)
    try {
      if (!(await this.isCurrent(item))) throw Error('Jira request changed. Sync and review again.')
      const path = '/rest/api/3/issue/' + item.id + '/transitions'
      const id = action === 'resolve' ? await this.resolveId(path) : undefined
      attempted.add(version)
      if (attempted.size > 4096) attempted.delete(attempted.values().next().value!)
      if (id) {
        await this.request(path, { transition: { id } }, 204)
      } else {
        z.object({ id: numberId, public: z.literal(action === 'send') }).parse(
          await this.request(
            jsm + 'request/' + item.id + '/comment',
            { body, public: action === 'send' },
            201,
          ),
        )
      }
    } finally {
      pending.delete(key)
    }
  }
}
