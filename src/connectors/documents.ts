import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { authorizationCode } from './pkce'
import { bounded, maxDownload, maxText, wordText } from './documentText'
import type { Service } from '../core/service'
import type { DatabaseSync } from 'node:sqlite'

const googleScope = 'https://www.googleapis.com/auth/drive.readonly'
const microsoftScope = 'Sites.Read.All'
const microsoftLogin = 'https://login.microsoftonline.com/organizations/oauth2/v2.0/'
const graph = 'https://graph.microsoft.com/v1.0'
const drive = 'https://www.googleapis.com/drive/v3/files/'
const googleId = /^[a-zA-Z0-9_-]{5,256}$/
const sharepointHost = /^[a-z0-9][a-z0-9-]*\.sharepoint\.com$/
const source = z.strictObject({
  provider: z.enum(['google', 'sharepoint']),
  url: z.string().trim().min(1).max(4096),
  client: z.string().trim().max(64).optional(),
})
export type DocumentSource = z.infer<typeof source>
type Preview = { key: string; body: string; update: boolean }
declare module '../types' {
  interface Api {
    previewDocument(account: string, input: DocumentSource): Promise<Preview>
    importDocument(account: string, key: string): Promise<string>
    discardDocument(key: string): Promise<void>
  }
}
type Configuration = {
  google: () => Promise<{ client_id: string }>
  microsoft?: string
  open: (url: string) => Promise<void>
}
type Target = { fileId: string } | { host: string; site: string; path: string[] }
function parts(url: URL) {
  return url.pathname
    .split('/')
    .slice(1)
    .map((s) => {
      const value = decodeURIComponent(s)
      if (!value || value === '.' || value === '..' || /[\\/\x00-\x1f%]/.test(value))
        throw Error('Invalid path.')
      return value
    })
}
export function parseDocument(input: DocumentSource): Target {
  const x = source.parse(input)
  if (/(?:^|\/)(?:\.|%2e){1,2}(?=\/|\?|#|$)/i.test(x.url)) throw Error('Invalid document path.')
  const url = new URL(x.url)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || x.url.includes('\\'))
    throw Error('Invalid file link.')
  if (x.provider === 'google') {
    const id =
      url.hostname === 'docs.google.com'
        ? url.pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([\w-]+)(?:\/|$)/)?.[1]
        : url.hostname === 'drive.google.com'
          ? url.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/)?.[1]
          : ''
    if (!id || !googleId.test(id)) throw Error('Use a Google Docs or Drive file link.')
    return { fileId: id }
  }
  if (!sharepointHost.test(url.hostname)) throw Error('Use a SharePoint document path.')
  const path = parts(url)
  if (/^:[a-z]:$/i.test(path[0]) && path[1] === 'r') path.splice(0, 2)
  if (
    !['sites', 'teams'].includes(path[0]) ||
    path.length < 4 ||
    path.some((s) => s.includes(':')) ||
    !/[.](md|txt|docx)$/i.test(path.at(-1)!)
  )
    throw Error('Use a direct SharePoint file path.')
  return { host: url.hostname, site: path.slice(0, 2).map(encodeURIComponent).join('/'), path }
}
async function json(response: Response) {
  if (!response.ok) throw Error('Provider request failed.')
  return JSON.parse((await bounded(response, 512000)).toString()) as unknown
}
async function signIn(input: DocumentSource, config: Configuration) {
  const google = input.provider === 'google'
  const scope = google ? googleScope : microsoftScope
  const client = google
    ? await config.google()
    : {
        client_id: z
          .string()
          .uuid()
          .parse(input.client || config.microsoft),
      }
  const grant = await authorizationCode(
    google ? 'https://accounts.google.com/o/oauth2/v2/auth' : microsoftLogin + 'authorize',
    client.client_id,
    google ? 'http://127.0.0.1:47388/' : 'http://127.0.0.1:47389/sharepoint',
    scope,
    config.open,
  )
  // Access is transient. Do not request offline access, save bearer tokens or reuse mailbox grants.
  const { scope: _, ...code } = grant
  const data = await json(
    await fetch(google ? 'https://oauth2.googleapis.com/token' : microsoftLogin + 'token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      body: new URLSearchParams({ client_id: client.client_id, ...code, ...(google ? {} : { scope }) }),
    }),
  )
  const token = z
    .object({
      token_type: z.string().regex(/^Bearer$/i),
      access_token: z.string().min(1),
      scope: z.string(),
    })
    .parse(data)
  const scopes = token.scope
    .split(' ')
    .map((value) => (google ? value : value.replace(/^https:\/\/graph\.microsoft\.com\//, '')))
  if (
    !scopes.includes(scope) ||
    scopes.some((s) => s !== scope && !['openid', 'profile', 'email'].includes(s))
  )
    throw Error('Expected only read access.')
  return token.access_token
}
async function get(url: string, token: string, redirect: 'manual' | 'error' = 'error') {
  return fetch(url, {
    headers: { Authorization: 'Bearer ' + token },
    redirect,
    signal: AbortSignal.timeout(25000),
  })
}
async function extract(name: string, response: Response, doc = false) {
  if (
    response.status !== 200 ||
    response.headers.get('content-type')?.toLowerCase().includes('text/html')
  )
    throw Error('Invalid document.')
  if (!doc && /\.docx$/i.test(name)) return wordText(await bounded(response, maxDownload))
  const value = new TextDecoder('utf-8', { fatal: true }).decode(await bounded(response, maxText)).trim()
  if (!value || value.includes('\0')) throw Error('Empty or binary file.')
  return value
}
async function googleFile(id: string, token: string) {
  const base = drive + id
  const file = z
    .object({
      id: z.literal(id),
      name: z.string().min(1),
      mimeType: z.string(),
      trashed: z.literal(false),
    })
    .parse(
      await json(await get(base + '?supportsAllDrives=true&fields=id,name,mimeType,trashed', token)),
    )
  const doc = file.mimeType === 'application/vnd.google-apps.document'
  if (
    !doc &&
    (!/\.(md|txt|docx)$/i.test(file.name) || file.mimeType.startsWith('application/vnd.google-apps.'))
  )
    throw Error('Unsupported file.')
  const path = doc ? '/export?mimeType=text%2Fplain' : '?alt=media&supportsAllDrives=true'
  const response = await get(base + path, token)
  return { id, name: file.name, text: await extract(file.name, response, doc) }
}
const driveId = z.string().regex(/^[A-Za-z0-9!_=-]{1,512}$/)
async function sharePointFile(target: Extract<Target, { host: string }>, token: string) {
  const { host, site, path } = target
  const meta = async (suffix: string) => json(await get(graph + suffix, token))
  const info = z
    .object({ id: z.string().regex(/^[A-Za-z0-9.,_-]{1,512}$/) })
    .parse(await meta('/sites/' + host + ':/' + site + '?$select=id'))
  const drives = z
    .object({ value: z.array(z.object({ id: driveId, webUrl: z.string() })) })
    .parse(await meta('/sites/' + info.id + '/drives?$select=id,webUrl'))
  const match = drives.value.find((d) => {
    const location = new URL(d.webUrl)
    if (location.origin !== 'https://' + host) return false
    location.pathname = location.pathname.replace(/\/$/, '')
    return (
      location.pathname.toLowerCase() ===
      ('/' + path.slice(0, 3).map(encodeURIComponent).join('/')).toLowerCase()
    )
  })
  if (!match) throw Error('Missing document library.')
  const library = '/drives/' + match.id
  const item = z
    .object({
      id: driveId,
      name: z.string(),
      file: z.object({}),
      size: z.number().int().positive().max(maxDownload),
    })
    .parse(
      await meta(
        library +
          '/root:/' +
          path.slice(3).map(encodeURIComponent).join('/') +
          '?$select=id,name,file,size',
      ),
    )
  if (item.name !== path.at(-1)) throw Error('Unexpected file name.')
  const response = await get(graph + library + '/items/' + item.id + '/content', token, 'manual')
  let file = response
  if (response.status === 302) {
    const link = new URL(response.headers.get('location') || '')
    if (link.origin !== 'https://' + host || link.username || link.password)
      throw Error('Unsafe download redirect.')
    // Graph returns a short-lived signed URL. Never forward the Graph bearer token.
    file = await fetch(link.href, { redirect: 'error', signal: AbortSignal.timeout(25000) })
  }
  return {
    id: host + '/' + match.id + '/' + item.id,
    name: item.name,
    text: await extract(item.name, file),
  }
}
export async function readDocument(input: DocumentSource, config: Configuration) {
  let target: Target
  try {
    target = parseDocument(input)
  } catch {
    throw Error('Use a Google Docs, Drive file or direct SharePoint file link.')
  }
  let token: string
  try {
    token = await signIn(input, config)
  } catch {
    throw Error('Sign-in failed. Check your desktop OAuth client and read permissions.')
  }
  try {
    const file =
      'fileId' in target ? await googleFile(target.fileId, token) : await sharePointFile(target, token)
    const title = file.name.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 180)
    const body = '# ' + title + '\n\n' + file.text
    if (Buffer.byteLength(body) > maxText) throw Error('Too large.')
    return { id: file.id, body }
  } catch {
    throw Error('Cannot read this file. Check access, file type and the 1 MB text limit.')
  }
}
type Account = Pick<Service, 'settings' | 'guide' | 'guides' | 'saveGuide'>
export class DocumentImports {
  private pending?: {
    account: Account
    settings: Account['settings']
    key: string
    body: string
    expires: number
    digest: string
    id: string
    version: string
  }
  private running = false
  private timer?: ReturnType<typeof setTimeout>
  discard(key: string) {
    if (this.pending?.key !== key) return
    this.reset()
  }
  reset() {
    this.pending = undefined
    clearTimeout(this.timer)
  }
  constructor(
    private db: DatabaseSync,
    private config: Configuration,
  ) {
    db.exec(
      'create table if not exists documentImports(digest text primary key,guide text,version text)',
    )
  }
  async preview(accountId: string, current: () => Account, input: DocumentSource): Promise<Preview> {
    if (this.running) throw Error('Finish the open sign-in first.')
    this.running = true
    if (this.pending) this.discard(this.pending.key)
    try {
      const account = current(),
        settings = account.settings
      const document = await readDocument(source.parse(input), this.config)
      if (current() !== account || account.settings !== settings)
        throw Error('Account changed. Start again.')
      const digest = createHash('sha256')
        .update(
          JSON.stringify([
            accountId,
            settings.mode,
            settings.host,
            settings.department,
            input.provider,
            document.id,
          ]),
        )
        .digest('hex')
      const previous = this.db
        .prepare('select guide,version from documentImports where digest=?')
        .get(digest)
      let id = '',
        version = ''
      if (previous && account.guides().some((g) => g.id === previous.guide)) {
        const guide = account.guide(String(previous.guide))
        if (!guide.local || guide.version !== previous.version)
          throw Error(
            'This copy has local edits. Save a separate copy of your edits and remove the old guide before reimporting.',
          )
        id = guide.id
        version = guide.version
      }
      const key = randomUUID()
      this.pending = {
        account,
        settings,
        key,
        body: document.body,
        expires: Date.now() + 600000,
        digest,
        id,
        version,
      }
      this.timer = setTimeout(() => this.discard(key), 600000)
      this.timer.unref()
      return { key, body: document.body, update: !!id }
    } finally {
      this.running = false
    }
  }
  save(account: Account, key: string) {
    const p = this.pending
    if (
      !p ||
      key !== p.key ||
      p.account !== account ||
      p.settings !== account.settings ||
      Date.now() >= p.expires
    )
      throw Error('Review this file again before importing.')
    const saved = account.saveGuide(p.id, p.version, p.body)
    this.discard(key)
    if (!saved) throw Error('Could not save this guide.')
    this.db
      .prepare('insert or replace into documentImports values(?,?,?)')
      .run(p.digest, saved.id, saved.version)
    return saved.path
  }
}
