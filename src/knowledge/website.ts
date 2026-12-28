import { Parser } from 'htmlparser2'
import { resolve4 } from 'node:dns/promises'
import { get } from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import type { Knowledge } from './index'

export function section(input: string) {
  if (input.length > 2048) throw Error('Website URL too long.')
  const u = new URL(input)
  if (
    u.protocol !== 'https:' ||
    u.port ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !u.hostname.includes('.') ||
    isIP(u.hostname) ||
    !/^[a-z0-9.-]+$/.test(u.hostname) ||
    u.hostname.endsWith('.') ||
    /[%\\]/.test(u.pathname) ||
    /(?:^|\/)\.\.?(?:\/|$)/.test(input) ||
    /[\\\s]/.test(input)
  )
    throw Error('Use a public HTTPS section URL without credentials, parameters or encoded paths.')
  return u
}
export function publicAddress(ip: string) {
  if (isIP(ip) !== 4 || ipaddr.parse(ip).range() !== 'unicast')
    throw Error('Only public IPv4 sites can be indexed.')
  return ip
}
function inside(root: URL, next: string, page: string) {
  try {
    const u = new URL(next, page)
    u.hash = ''
    const base = root.pathname.replace(/\/$/, '')
    if (
      u.origin !== root.origin ||
      !(u.pathname === base || u.pathname.startsWith(base + '/')) ||
      u.href.length > 2048 ||
      /\.(?:png|jpg|gif|webp|svg|zip|pdf|js|css|mp4|xml)$/i.test(u.pathname)
    )
      return
    return section(u.href).href
  } catch {
    return
  }
}
async function download(url: string, signal: AbortSignal) {
  const u = section(url)
  const ips = (await resolve4(u.hostname)).map(publicAddress)
  if (!ips.length) throw Error('Could not resolve website.')
  signal.throwIfAborted()
  return new Promise<{ html?: string; redirect?: string }>((resolve, reject) => {
    const req = get(
      {
        hostname: ips[0],
        servername: u.hostname,
        headers: {
          Host: u.hostname,
          Accept: 'text/html',
          'User-Agent': 'b3.inbox/1.0 (knowledge importer)',
        },
        path: u.pathname,
        agent: false,
        signal,
        maxHeaderSize: 16384,
      },
      (res) => {
        const code = res.statusCode || 0
        if (code >= 300 && code < 400 && res.headers.location) {
          res.destroy()
          resolve({ redirect: res.headers.location })
          return
        }
        if (code !== 200 || !/^text\/html\b/i.test(res.headers['content-type'] || '')) {
          res.destroy()
          reject(Error('Website must return public HTML.'))
          return
        }
        let bytes = 0
        const chunks: Buffer[] = []
        res.on('error', reject)
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > 2000000) res.destroy(Error('Web page exceeds 2 MB.'))
          else chunks.push(chunk)
        })
        res.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('error', reject)
  })
}
function parse(html: string) {
  const links = new Set<string>(),
    words: string[] = [],
    title: string[] = []
  let skip = 0,
    heading = false
  const parser = new Parser({
    onopentag(name, attrs) {
      if (
        skip ||
        ['style', 'script', 'noscript', 'svg', 'form', 'template', 'iframe'].includes(name) ||
        attrs.hidden !== undefined
      ) {
        skip++
        return
      }
      if (name === 'title') heading = true
      if (name === 'a' && attrs.href && links.size < 3000) links.add(attrs.href)
      if (/^(p|li|br|div|h[1-6]|tr)$/.test(name)) words.push('\n')
    },
    onclosetag(name) {
      if (skip) {
        skip--
        return
      }
      if (name === 'title') heading = false
    },
    ontext(text) {
      if (!skip) (heading ? title : words).push(text.replace(/\s+/g, ' '))
    },
  })
  parser.end(html)
  return {
    title: title.join('').trim().slice(0, 200),
    body: words
      .join(' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/ *\n[ \n]*/g, '\n')
      .trim(),
    links,
  }
}
export async function crawl(url: string, read = download, check = () => {}) {
  const root = section(url),
    queue = new Set([root.href]),
    pages: string[] = [],
    parts: string[] = []
  let requests = 0
  let skipped = 0,
    limited = false,
    bytes = 0
  const deadline = AbortSignal.timeout(120000)
  for (const page of queue) {
    check()
    deadline.throwIfAborted()
    if (pages.length + skipped >= 50 || ++requests > 60) {
      limited = true
      break
    }
    try {
      const response = await read(page, AbortSignal.any([deadline, AbortSignal.timeout(12000)]))
      if (response.redirect) {
        const target = inside(root, response.redirect, page)
        if (!target || queue.has(target) || queue.size >= 2000)
          throw Error('Redirect outside the selected section or loop.')
        queue.add(target)
        if (!pages.length && queue.size > 5) throw Error('Too many redirects.')
        continue
      }
      const doc = parse(response.html || '')
      if (!doc.body) throw Error('No readable text in page.')
      const part = '## ' + (doc.title || page) + '\nSource: ' + page + '\n\n' + doc.body
      bytes += Buffer.byteLength(part) + 2
      if (bytes > 950000) {
        if (!pages.length) throw Error('Section too large. Choose a smaller path.')
        limited = true
        break
      }
      pages.push(page)
      parts.push(part)
      for (const href of doc.links) {
        const child = inside(root, href, page)
        if (child && queue.size < 2000) queue.add(child)
      }
    } catch (e) {
      if (!pages.length) throw e
      skipped++
    }
  }
  check()
  if (!pages.length) throw Error('No pages available.')
  return {
    pages,
    skipped,
    limited,
    body: '# Website · ' + root.hostname + root.pathname + '\n\n' + parts.join('\n\n'),
  }
}
export const websiteRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('preview'), url: z.string().max(2048) }),
  z.strictObject({
    action: z.literal('save'),
    token: z.string(),
    minutes: z
      .number()
      .int()
      .min(0)
      .max(43200)
      .refine((m) => !m || m >= 60),
  }),
  z.strictObject({ action: z.literal('stop'), url: z.string() }),
])
export type Site = {
  url: string
  id: string
  version: string
  minutes: number
  next: number
  status: string
}
export class Websites {
  private pending?: {
    scope: string
    url: string
    token: string
    data: Awaited<ReturnType<typeof crawl>>
    previous?: Site
  }
  private running = false
  constructor(
    private db: DatabaseSync,
    private index: Knowledge,
    private fetchPages = crawl,
  ) {
    db.exec(
      'create table if not exists websiteSources(scope text,url text,data text,primary key(scope,url))',
    )
  }
  list(scope: string) {
    return this.db
      .prepare('select data from websiteSources where scope=?')
      .all(scope)
      .map((r) => JSON.parse(String(r.data)) as Site)
  }
  private store(scope: string, site: Site) {
    this.db
      .prepare('insert or replace into websiteSources values(?,?,?)')
      .run(scope, site.url, JSON.stringify(site))
  }
  private commit(
    scope: string,
    url: string,
    data: Awaited<ReturnType<typeof crawl>>,
    minutes: number,
    previous?: Site,
  ) {
    const current = this.list(scope).find((x) => x.url === url)
    if (JSON.stringify(previous) !== JSON.stringify(current))
      throw Error('Source changed. Preview again.')
    let doc = current ? this.index.read(current.id) : null
    if (doc && doc.version !== current?.version)
      throw Error('Local edits protected. Stop sync before importing a separate copy.')
    if (doc?.body !== data.body)
      doc = this.index.save(scope, current?.id || '', current?.version || '', data.body)
    this.store(scope, {
      url,
      id: doc!.id,
      version: doc!.version,
      minutes,
      next: minutes ? Date.now() + minutes * 60000 : 0,
      status: data.pages.length + ' pages indexed',
    })
  }
  async request(scope: string, raw: unknown, check: () => void) {
    const r = websiteRequest.parse(raw)
    let preview
    if (r.action === 'stop') {
      this.db.prepare('delete from websiteSources where scope=? and url=?').run(scope, r.url)
    } else if (r.action === 'preview') {
      if (this.running) throw Error('Website sync in progress.')
      this.running = true
      try {
        const url = section(r.url).href
        const previous = this.list(scope).find((s) => s.url === url)
        const data = await this.fetchPages(url, download, check)
        check()
        this.pending = { scope, url, data, previous, token: crypto.randomUUID() }
        preview = { ...data, url, token: this.pending.token }
      } finally {
        this.running = false
      }
    } else if (r.action === 'save') {
      const p = this.pending
      if (!p || p.token !== r.token || p.scope !== scope) throw Error('Preview this source again.')
      if (r.minutes && (p.data.skipped || p.data.limited))
        throw Error('Choose a smaller, fully accessible section for auto-sync.')
      this.commit(scope, p.url, p.data, r.minutes, p.previous)
      this.pending = undefined
    }
    return { sites: this.list(scope), preview }
  }
  async tick(scope: string, check: () => void) {
    if (this.running) return
    const site = this.list(scope).find((x) => x.minutes && x.next <= Date.now())
    if (!site) return
    this.running = true
    try {
      const data = await this.fetchPages(site.url, download, check)
      check()
      if (data.limited || data.skipped) throw Error('Incomplete refresh')
      this.commit(scope, site.url, data, site.minutes, site)
    } catch {
      if (this.list(scope).some((x) => JSON.stringify(x) === JSON.stringify(site)))
        this.store(scope, {
          ...site,
          next: Date.now() + site.minutes * 60000,
          status: 'Refresh failed · previous copy kept',
        })
    } finally {
      this.running = false
    }
  }
}
