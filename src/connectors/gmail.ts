import type { Operation } from '../core/ticketActions'
import { checkAccess } from './access'
import { randomBytes, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { Ticket } from '../types'

const scope = 'https://www.googleapis.com/auth/gmail.modify'
const base = 'https://gmail.googleapis.com/gmail/v1/users/me/'

export const hostedGmailId = '948079149091-m8ku8epn6cqvui5n0hv6vn8ger88fq0b.apps.googleusercontent.com'
const endpoint = 'https://auth.b3inbox.com/v1/google/token'
const marker = 'b3:google:v1:'

// A customer-managed registration never falls back to the hosted broker.
let localClient: { client_id: string; client_secret: string } | undefined
export function configurePrivateGmail(raw: string) {
  try {
    const { client_id, client_secret } = JSON.parse(raw).installed
    if (
      typeof client_id !== 'string' ||
      !/^[a-zA-Z0-9_-]+[.]apps[.]googleusercontent[.]com$/.test(client_id) ||
      client_id === hostedGmailId ||
      typeof client_secret !== 'string' ||
      !/^[a-zA-Z0-9_-]{8,512}$/.test(client_secret)
    )
      throw Error()
    localClient = { client_id, client_secret }
    process.env.GMAIL_CLIENT_ID = client_id
  } catch {
    throw Error('Invalid organization Gmail desktop registration.')
  }
}
function credentials() {
  if (localClient) return localClient
  if (process.env.B3_PRIVATE_GMAIL_FILE !== undefined)
    throw Error('Organization Gmail registration required.')
  const { GMAIL_CLIENT_ID: client_id } = process.env
  if (!client_id) throw Error('Google sign-in is unavailable in this build of b3.inbox.')
  return { client_id }
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const result = await fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
  })
  if (url === endpoint && result.status === 400)
    throw Error('Gmail authorization expired or was rejected. Reconnect Gmail.')
  if (url === endpoint && !result.ok)
    throw Error('Gmail sign-in is temporarily unavailable. Try again later.')
  if (url === 'https://oauth2.googleapis.com/token' && result.status === 400) {
    const failure = await result.json().catch(() => null)
    if (
      failure?.error === 'invalid_request' &&
      /client[_ ]secret.*(missing|required)|missing.*client[_ ]secret/i.test(
        failure.error_description || '',
      )
    )
      throw Error(
        'Google requires additional app configuration. Your administrator needs to enable Gmail sign-in for b3.inbox.',
      )
  }
  checkAccess(result.status)
  if (!result.ok)
    throw Error('Gmail returned HTTP ' + result.status + '. Check the connection and permissions.')
  return result.json() as Promise<T>
}

async function exchange(params: Record<string, string>) {
  const { client_id } = credentials()
  const hosted = client_id === hostedGmailId
  if (params.grant_type === 'refresh_token') {
    // Never submit grants from a local registration to a hosted service.
    if (hosted !== params.refresh_token.startsWith(marker))
      throw Error('Registration changed. Reconnect Gmail.')
    if (hosted) params = { ...params, refresh_token: params.refresh_token.slice(marker.length) }
  }
  const form = { ...credentials(), ...params }
  const data = await request<{
    access_token: string
    refresh_token?: string
    scope?: string
    expires_in: number
  }>(hosted ? endpoint : 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    ...(hosted
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(form) }
      : { body: new URLSearchParams(form) }),
  })
  if (
    hosted &&
    (data.scope !== scope ||
      !Number.isSafeInteger(data.expires_in) ||
      typeof data.access_token !== 'string' ||
      (params.grant_type === 'authorization_code' && typeof data.refresh_token !== 'string'))
  )
    throw Error('Invalid Gmail authorization response.')
  if (!data.access_token || (data.scope && !data.scope.split(' ').includes(scope)))
    throw Error('Gmail access was not granted.')
  return data
}

async function api<T>(access: string, path: string, body?: object) {
  return request<T>(base + path, {
    headers: {
      Authorization: 'Bearer ' + access,
      'Content-Type': 'application/json',
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
}
async function profile(access: string) {
  const { emailAddress } = await api<{ emailAddress: string }>(access, 'profile')
  if (!address(emailAddress)) throw Error('Gmail returned an invalid account.')
  return emailAddress.toLowerCase()
}

// Only the system browser receives the Google authorization URL. Neither the
// client secret nor either token is sent to the loopback listener or renderer.
export async function authorizeGmail(
  open: (url: string) => Promise<void>,
): Promise<{ email: string; refreshToken: string }> {
  const { client_id } = credentials()
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const bound = server.address()
    if (!bound || typeof bound === 'string') throw Error('Gmail authorization callback unavailable.')
    const redirect_uri = 'http://127.0.0.1:' + bound.port
    const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    auth.search = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: 'code',
      scope,
      access_type: 'offline',
      prompt: 'consent select_account',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString()
    const code = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Gmail sign-in timed out.')), 180000)
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('Referrer-Policy', 'no-referrer')
        if (
          req.method !== 'GET' ||
          req.headers.host !== '127.0.0.1:' + bound.port ||
          !req.url?.startsWith('/?')
        ) {
          res.writeHead(400).end('Invalid request.')
          return
        }
        const query = new URLSearchParams(req.url.slice(2))
        if (query.get('state') !== state) {
          res.writeHead(403).end('Invalid sign-in session.')
          return
        }
        const result = query.get('code')
        if (!result || query.has('error')) {
          res.end('Authorization cancelled. Return to b3.inbox.')
          reject(Error('Gmail authorization cancelled.'))
          return
        }
        res.end('Return to b3.inbox to finish connecting Gmail. You can close this tab.')
        resolve(result)
      })
      open(auth.href).catch(reject)
    })
    const data = await exchange({
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri,
    })
    if (!data.refresh_token) throw Error('Google did not issue offline access. Reconnect Gmail.')
    return {
      email: await profile(data.access_token),
      refreshToken: client_id === hostedGmailId ? marker + data.refresh_token : data.refresh_token,
    }
  } finally {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
  }
}

interface Part {
  mimeType: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { data?: string }
  parts?: Part[]
}
interface Mail {
  id: string
  internalDate: string
  labelIds?: string[]
  payload: Part
}
interface Thread {
  id: string
  historyId: string
  messages: Mail[]
}

function header(mail: Mail, name: string) {
  const fields = (mail.payload.headers || []).filter((h) => h.name.toLowerCase() === name)
  if (fields.length > 1) return '\n'
  return fields[0]?.value || ''
}

// A deliberately narrow mailbox grammar. Never turn ambiguous or multi-address
// input into an outbound recipient. Do not copy To, Cc or Bcc from the thread.
function address(field: string) {
  if (!field || /[\r\n\x00]/.test(field)) return ''
  const value = field.trim().match(/^(?:(?:"[^"]*"|[^"<>@,;]*)\s*<([^<>]+)>|([^<>]+))$/)
  const email = (value?.[1] || value?.[2] || '').trim().toLowerCase()
  return /^[a-z0-9_+.'%-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) ? email : ''
}
function content(part: Part, type: string): string {
  if (part.filename || part.mimeType === 'message/rfc822') return ''
  if (part.mimeType === type && part.body?.data) {
    const text = Buffer.from(part.body.data, 'base64url').toString('utf8')
    return type === 'text/plain'
      ? text
      : text
          .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
          .replace(/<br\s*\/?>|<\/p>/gi, '\n')
          .replace(/<[^>]*>/g, '')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&lt;/gi, '<')
          .replace(/&gt;/gi, '>')
          .replace(/&amp;/gi, '&')
  }
  return (part.parts || [])
    .map((p) => content(p, type))
    .filter(Boolean)
    .join('\n')
}
function text(mail: Mail) {
  return content(mail.payload, 'text/plain').trim() || content(mail.payload, 'text/html').trim()
}
const validId = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)
function prepare(thread: Thread, email: string, department: string) {
  if (!thread.historyId || !Array.isArray(thread.messages)) throw Error('Missing Gmail history.')
  const messages = [...thread.messages].sort((a, b) => Number(a.internalDate) - Number(b.internalDate))
  const latest = messages.at(-1)
  if (
    !latest?.labelIds?.includes('INBOX') ||
    latest.labelIds.includes('SENT') ||
    messages.some((m) => m.labelIds?.some((l) => ['TRASH', 'SPAM', 'DRAFT'].includes(l))) ||
    (department && !messages.some((m) => m.labelIds?.includes(department)))
  )
    return null
  const customer = address(header(latest, 'from'))
  if (!customer || customer === email || !text(latest)) return null
  const item: Ticket = {
    id: thread.id,
    source: 'gmail',
    subject: header(latest, 'subject') || '(no subject)',
    customer,
    department: department || 'INBOX',
    updatedAt: new Date(Number(latest.internalDate)).toISOString(),
    messages: messages.map((m) => ({
      role: m.labelIds?.includes('SENT') || address(header(m, 'from')) === email ? 'agent' : 'customer',
      text: text(m) || '[No readable message body]',
      at: new Date(Number(m.internalDate)).toISOString(),
    })),
    revision: createHash('sha256')
      .update(JSON.stringify([email, thread.historyId, thread.id, messages.map((m) => m.id)]))
      .digest('hex'),
  }
  return { item, latest }
}

function reply(latest: Mail, email: string, customer: string, body: string) {
  const replyTo = header(latest, 'reply-to')
  const subject = header(latest, 'subject')
  const parent = header(latest, 'message-id').trim()
  const auto = header(latest, 'auto-submitted')
  if (
    !body.trim() ||
    !address(email) ||
    (replyTo && address(replyTo) !== customer) ||
    !/^<[^\s<>@]+@[^\s<>@]+>$/.test(parent) ||
    /[^\x20-\x7e]/.test(parent) ||
    parent.length > 800 ||
    /[\r\n\0]/.test(subject) ||
    (auto && auto.toLowerCase() !== 'no') ||
    header(latest, 'list-id')
  )
    throw Error('Review the recipients and reply directly in Gmail for this message.')
  const encoded = Buffer.from(body.replace(/\r?\n/g, '\r\n'))
    .toString('base64')
    .match(/.{1,76}/g)!
    .join('\r\n')
  // Fold encoded subject words only between Unicode code points.
  const words = subject.match(/.{1,10}/gsu) || []
  const encodedSubject = words
    .map((w) => '=?UTF-8?B?' + Buffer.from(w).toString('base64') + '?=')
    .join('\r\n ')
  const mime = [
    'From: ' + email,
    'To: ' + customer,
    'Subject: ' + encodedSubject,
    'In-Reply-To: ' + parent,
    'References: ' + parent,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encoded,
  ].join('\r\n')
  return Buffer.from(mime).toString('base64url')
}

export class Gmail {
  private access = ''
  private expiry = 0
  private email: string
  constructor(
    email: string,
    private refreshToken: string,
  ) {
    this.email = email.toLowerCase()
    if (!this.email || address(this.email) !== this.email || !refreshToken)
      throw Error('Reconnect Gmail.')
  }

  private async token() {
    if (this.access && Date.now() < this.expiry) return this.access
    const data = await exchange({
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
    })
    if ((await profile(data.access_token)) !== this.email)
      throw Error('Gmail account mismatch. Reconnect Gmail.')
    this.access = data.access_token
    this.expiry = Date.now() + (data.expires_in - 60) * 1000
    return this.access
  }

  private async search(department: string, limit: number) {
    const params = new URLSearchParams({
      labelIds: 'INBOX',
      maxResults: String(limit),
    })
    if (department && department !== 'INBOX') params.append('labelIds', department)
    const result = await api<{ threads?: { id: string }[] }>(await this.token(), 'threads?' + params)
    return (result.threads || []).slice(0, limit)
  }

  async testConnection(department: string) {
    await this.search(department, 1)
  }

  private async get(id: string, department: string) {
    if (!validId(id)) throw Error('Invalid Gmail thread id.')
    const thread = await api<Thread>(await this.token(), 'threads/' + id + '?format=full')
    if (thread.id !== id) throw Error('Gmail thread mismatch.')
    return prepare(thread, this.email, department)
  }

  async list(department: string, _cached?: ReadonlyMap<string, Ticket>, limit = 25): Promise<Ticket[]> {
    const result: Ticket[] = []
    for (const { id } of await this.search(department, limit)) {
      const current = await this.get(id, department)
      if (current) result.push(current.item)
    }
    return result
  }

  async isCurrent(item: Ticket) {
    const latest = await this.get(item.id, item.department)
    return latest?.item.revision === item.revision
  }
  async manage(item: Ticket, op: Operation) {
    if (!['spam', 'star', 'unstar', 'read', 'unread'].includes(op.kind))
      throw Error('Unsupported action.')
    return this.act(item, op.kind as 'spam' | 'star' | 'unstar' | 'read' | 'unread', op.value ?? '')
  }
  async act(
    ticket: Ticket,
    action: 'send' | 'resolve' | 'spam' | 'star' | 'unstar' | 'read' | 'unread',
    body: string,
  ): Promise<void> {
    if (
      ticket.source !== 'gmail' ||
      !['send', 'resolve', 'spam', 'star', 'unstar', 'read', 'unread'].includes(action)
    )
      throw Error('Invalid Gmail action.')
    const fresh = await this.get(ticket.id, ticket.department)
    if (
      !fresh ||
      fresh.item.revision !== ticket.revision ||
      fresh.item.customer !== ticket.customer ||
      fresh.item.subject !== ticket.subject
    )
      throw Error('Gmail conversation changed. Sync and review again.')
    const access = await this.token()
    if (action !== 'send' && action !== 'resolve') {
      const label =
        action === 'spam' ? 'SPAM' : action === 'star' || action === 'unstar' ? 'STARRED' : 'UNREAD'
      const add = ['spam', 'unread', 'star'].includes(action)
      const result = await api<Thread>(access, 'threads/' + ticket.id + '/modify', {
        ...(add ? { addLabelIds: [label] } : { removeLabelIds: [label] }),
        ...(action === 'spam' ? { removeLabelIds: ['INBOX'] } : {}),
      })
      if (
        result.id !== ticket.id ||
        !result.messages?.length ||
        result.messages.some((m) => !m.labelIds || m.labelIds.includes(label) !== add)
      )
        throw Error('Verify labels in Gmail.')
      return
    }
    if (action === 'resolve') {
      const response = await api<Thread>(access, 'threads/' + ticket.id + '/modify', {
        removeLabelIds: ['INBOX'],
      })
      if (response.id !== ticket.id || response.messages?.some((m) => m.labelIds?.includes('INBOX')))
        throw Error('Gmail archive could not be verified.')
      return
    }
    const raw = reply(fresh.latest, this.email, fresh.item.customer, body)
    const response = await api<{ id: string; threadId: string }>(access, 'messages/send', {
      threadId: ticket.id,
      raw,
    })
    if (!response.id || response.threadId !== ticket.id)
      throw Error('Verify the reply in Gmail before retrying.')
  }
}
