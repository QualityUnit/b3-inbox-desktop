import type { Operation } from '../core/ticketActions'
import { checkAccess } from './access'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Ticket } from '../types'
import { authorizationCode } from './pkce'

const login = 'https://login.microsoftonline.com/common/oauth2/v2.0/'
const graph = 'https://graph.microsoft.com/v1.0/me'
const scope = 'offline_access User.Read Mail.ReadWrite Mail.Send'
const callback = 'http://127.0.0.1:47387/outlook'
const address = z.string().trim().email().toLowerCase()
const grantSchema = z.object({
  client: z.string().uuid(),
  access: z.string().min(1),
  refresh: z.string().min(1),
  expires: z.number(),
  id: z.string().min(1),
  email: address,
})
const token = z.object({
  token_type: z.string().regex(/^bearer$/i),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
})

async function request(access: string, path: string, body?: object, status = 200) {
  const result = await fetch(graph + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + access,
      'Content-Type': 'application/json',
      Prefer: 'outlook.body-content-type="text"',
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  checkAccess(result.status)
  if (result.status !== status)
    throw Error(
      result.status === 429
        ? 'Outlook rate limit reached. Try later.'
        : 'Outlook returned HTTP ' + result.status + '. Check permissions and reconnect if necessary.',
    )
  return status === 202 ? null : result.json()
}
async function exchange(client: string, params: Record<string, string>) {
  const result = await fetch(login + 'token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    body: new URLSearchParams({ client_id: client, scope, ...params }),
  })
  if (!result.ok) throw Error('Microsoft sign-in failed. Reconnect Outlook.')
  const data = token.safeParse(await result.json())
  if (!data.success) throw Error('Invalid Microsoft token response.')
  const access = data.data.access_token
  const profile = await request(access, '?$select=id,mail,userPrincipalName')
  return grantSchema.parse({
    client,
    access,
    refresh: data.data.refresh_token ?? params.refresh_token,
    expires: Date.now() + 1000 * data.data.expires_in,
    id: profile.id,
    email: profile.mail || profile.userPrincipalName,
  })
}
export async function authorizeOutlook(open: (url: string) => Promise<void>) {
  const client = process.env.OUTLOOK_CLIENT_ID?.trim()
  if (!client || !z.string().uuid().safeParse(client).success)
    throw Error('Microsoft sign-in is unavailable in this build of b3.inbox.')
  const auth = await exchange(
    client,
    await authorizationCode(login + 'authorize', client, callback, scope, open),
  )
  return { email: auth.email, refreshToken: JSON.stringify(auth) }
}
export async function renewOutlook(email: string, savedGrant: string) {
  const old = grantSchema.parse(JSON.parse(savedGrant))
  if (old.email !== email) throw Error('Outlook mailbox mismatch.')
  if (old.expires > Date.now() + 60000) return savedGrant
  const next = await exchange(old.client, { grant_type: 'refresh_token', refresh_token: old.refresh })
  if (next.email !== email || next.id !== old.id)
    throw Error('Outlook identity changed. Reconnect this mailbox.')
  return JSON.stringify(next)
}

const id = z.string().regex(/^[A-Za-z0-9+_/=-]{1,512}$/)
const recipient = z.object({ emailAddress: z.object({ address: z.string().optional() }) })
const message = z.object({
  id,
  conversationId: id,
  changeKey: z.string(),
  parentFolderId: id,
  subject: z.string().nullish(),
  from: recipient.nullish(),
  replyTo: z.array(recipient).default([]),
  toRecipients: z.array(recipient),
  sentDateTime: z.string().datetime({ offset: true }),
  isDraft: z.boolean(),
  uniqueBody: z.object({ contentType: z.literal('text'), content: z.string() }).nullish(),
})
const writing = new Set<string>()
export class Outlook {
  private access: string
  private folders?: Promise<string[]>
  constructor(
    private email: string,
    key: string,
  ) {
    const auth = grantSchema.parse(JSON.parse(key))
    if (auth.email !== email || auth.expires <= Date.now()) throw Error('Reconnect Outlook.')
    this.access = auth.access
  }
  private async inbox(limit: number, department: string) {
    if (department && department !== 'INBOX') throw Error('Only the Outlook Inbox is supported.')
    const result = await request(
      this.access,
      '/mailFolders/inbox/messages?$select=conversationId&$orderby=receivedDateTime%20desc&$top=' +
        limit,
    )
    return z.array(z.object({ conversationId: id })).parse(result.value)
  }
  async testConnection(department: string) {
    await this.inbox(1, department)
  }
  private async thread(conversation: string) {
    id.parse(conversation)
    this.folders ??= Promise.all(
      ['inbox', 'sentitems', 'archive'].map(async (name) =>
        id.parse((await request(this.access, '/mailFolders/' + name + '?$select=id')).id),
      ),
    )
    const [inbox, sent, archive] = await this.folders
    const query = new URLSearchParams({
      $filter: "conversationId eq '" + conversation + "'",
      $select: Object.keys(message.shape).join(','),
      $top: '50',
    })
    const result = await request(this.access, '/messages?' + query)
    if (result['@odata.nextLink']) return
    const items = z
      .array(message)
      .parse(result.value)
      .filter((m) => !m.isDraft && [inbox, sent, archive].includes(m.parentFolderId))
      .sort(
        (a, b) => Date.parse(a.sentDateTime) - Date.parse(b.sentDateTime) || a.id.localeCompare(b.id),
      )
    const last = items.at(-1)
    if (!last || last.parentFolderId !== inbox || items.some((m) => m.conversationId !== conversation))
      return
    const sender = address.safeParse(last.from?.emailAddress.address)
    if (!sender.success || sender.data === this.email) return
    const customer = sender.data
    // Keep other recipients' forwarded or internal messages out of the model.
    if (
      items.some((m) =>
        m.parentFolderId === sent
          ? m.toRecipients.length !== 1 ||
            m.toRecipients[0].emailAddress.address?.toLowerCase() !== customer
          : m.from?.emailAddress.address?.toLowerCase() !== customer,
      )
    )
      return
    const ticket: Ticket = {
      id: conversation,
      messageId: last.id,
      department: 'INBOX',
      customer,
      source: 'outlook',
      subject: last.subject || '(no subject)',
      updatedAt: last.sentDateTime,
      revision: createHash('sha256')
        .update(JSON.stringify([this.email, items]))
        .digest('hex'),
      messages: items.map((m) => ({
        role: m.parentFolderId === sent ? 'agent' : 'customer',
        text: m.uniqueBody?.content || '[No message text]',
        at: m.sentDateTime,
      })),
    }
    return { ticket, last, pending: items.filter((m) => m.parentFolderId === inbox), archive }
  }
  async list(department: string, _cached?: ReadonlyMap<string, Ticket>, limit = 25) {
    const rows = await this.inbox(limit, department)
    const tickets: Ticket[] = []
    for (const key of new Set(rows.map((r) => r.conversationId))) {
      const current = await this.thread(key)
      if (current) tickets.push(current.ticket)
    }
    return tickets
  }
  private async current(ticket: Ticket) {
    if (ticket.source !== 'outlook' || ticket.department !== 'INBOX') return
    const current = await this.thread(ticket.id)
    if (current?.ticket.revision === ticket.revision && current.ticket.customer === ticket.customer)
      return current
  }
  async isCurrent(t: Ticket) {
    return !!(await this.current(t))
  }
  async manage(item: Ticket, op: Operation) {
    if (!['junk'].includes(op.kind)) throw Error('Unsupported action.')
    return this.act(item, op.kind as 'junk', op.value ?? '')
  }
  async act(ticket: Ticket, action: 'send' | 'resolve' | 'junk', body: string) {
    const lock = this.email + '/' + ticket.id
    if (writing.has(lock)) throw Error('Outlook action already in progress.')
    writing.add(lock)
    try {
      const current = await this.current(ticket)
      if (!current) throw Error('Outlook conversation changed. Sync and review again.')
      const { last, pending, archive } = current
      const path = (key: string) => '/messages/' + encodeURIComponent(key)
      if (action === 'resolve' || action === 'junk') {
        const folder = action === 'junk' ? 'junkemail' : 'archive'
        const destination =
          action === 'junk'
            ? id.parse((await request(this.access, '/mailFolders/junkemail?$select=id')).id)
            : archive
        for (const entry of pending) {
          const moved = await request(
            this.access,
            path(entry.id) + '/move',
            { destinationId: folder },
            201,
          )
          if (moved.parentFolderId !== destination || moved.conversationId !== ticket.id)
            throw Error('Check the destination folder in Outlook.')
        }
        return
      }
      if (
        action !== 'send' ||
        !body.trim() ||
        last.replyTo.length > 1 ||
        last.replyTo.some((r) => r.emailAddress.address?.toLowerCase() !== ticket.customer)
      )
        throw Error('Review reply recipients directly in Outlook.')
      await request(
        this.access,
        path(last.id) + '/reply',
        { message: { body: { contentType: 'Text', content: body } } },
        202,
      )
    } finally {
      writing.delete(lock)
    }
  }
}
