import { Payloads } from '../storage/payloads'
import { GuideSearch } from './search'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, lstatSync, readFileSync, existsSync } from 'node:fs'
import { join, relative, isAbsolute } from 'node:path'
import type { Ticket, Evidence } from '../types'

const stop = new Set(
  'hello hi thank thanks could would your have this there their from about please with what when that will need help want more like looking know some into'.split(
    ' ',
  ),
)
export function allowedGuide(path: string, department: string, name?: string) {
  const match = /(?:^|[\\/])([a-z0-9_-]+)-guidance\.md$/i.exec(path)
  if (!match) return true
  const normalize = (s: string) => s.toLowerCase().replace(/[-_]+/g, ' ').trim()
  return [department, name].some((value) => value && normalize(value) === normalize(match[1]))
}
export class Knowledge {
  readonly finder: GuideSearch
  constructor(
    private db: DatabaseSync,
    readonly payloads = new Payloads(db),
  ) {
    this.finder = new GuideSearch(db)
    db.exec(
      'create table if not exists guideHistory(seq integer primary key,id text,scope text,version text,body text,at integer);create index if not exists guideById on guideHistory(scope,id,seq)',
    )
    db.exec(
      'create table if not exists sources(id text primary key,path text unique,original text);create table if not exists edits(id text primary key,scope text,path text,body text,version text)',
    )
    db.exec(
      'CREATE VIRTUAL TABLE IF NOT EXISTS guides USING fts5(title, body, path, tokenize="porter unicode61")',
    )
  }
  private chunk(path: string, body: string) {
    const insert = this.db.prepare('insert into guides values (?,?,?)')
    let title = path
    for (const section of body.split(/(?=^#{1,3} )/m)) {
      title = section.match(/^#+ (.+)/)?.[1] || title
      for (let i = 0; i < section.length; i += 1700)
        if (section.slice(i, i + 1900).trim()) insert.run(title, section.slice(i, i + 1900).trim(), path)
    }
  }
  list() {
    return this.db
      .prepare(
        'select id,sources.path as path,version from sources left join edits using(id) order by path',
      )
      .all()
      .map((r) => ({ id: String(r.id), path: String(r.path), edited: !!r.version }))
  }
  read(id: string) {
    const r = this.db
      .prepare(
        'select id,sources.path as path,original,body,version from sources left join edits using(id) where id=?',
      )
      .get(id)
    if (!r) throw Error('Source unavailable. Reindex and try again.')
    const body =
      r.body == null && r.original == null ? '' : this.payloads.read(String(r.body ?? r.original))
    return {
      id,
      path: String(r.path),
      body,
      version: String(r.version ?? createHash('sha256').update(body).digest('hex')),
      edited: !!r.version,
      local: r.original === null,
    }
  }
  history(scope: string, id: string) {
    this.read(id)
    return this.db
      .prepare(
        'select version,at,body from guideHistory where scope=? and id=? order by seq desc limit 10',
      )
      .all(scope, id)
      .map((row) => ({ version: String(row.version), at: Number(row.at), body: String(row.body) }))
  }
  save(scope: string, id: string, version: string, body: string | null) {
    if (body !== null && (typeof body !== 'string' || !body.trim() || Buffer.byteLength(body) > 1000000))
      throw Error('Use 1 byte to 1 MB of Markdown.')
    const old = this.db.prepare('select body from edits where id=?').get(id)?.body
    let staged: string | undefined
    this.db.exec('begin immediate')
    try {
      if (id === '') {
        id = randomUUID()
        const title =
          body
            ?.trim()
            .split('\n')[0]
            .replace(/[^\p{L}\p{N} _-]/gu, '')
            .trim()
            .slice(0, 60) || 'Guide'
        this.db
          .prepare('insert into sources values(?,?,null)')
          .run(id, 'Notebook/' + title + ' · ' + id.slice(0, 8) + '.md')
      }
      const doc = this.read(id)
      if (version !== '' ? version !== doc.version : !doc.local || doc.edited)
        throw Error('This guide changed. Reopen it before saving.')
      this.db.prepare('delete from guides where path=?').run(doc.path)
      if (body === null) {
        this.db.prepare('delete from guideHistory where id=? and scope=?').run(id, scope)
        this.db.prepare('delete from edits where id=?').run(id)
        if (doc.local) this.db.prepare('delete from sources where id=?').run(id)
        else this.chunk(doc.path, this.read(id).body)
      } else {
        if (doc.edited && doc.body !== body) {
          this.db
            .prepare('insert into guideHistory(id,scope,version,body,at) values(?,?,?,?,?)')
            .run(id, scope, doc.version, doc.body, Date.now())
          this.db
            .prepare(
              'delete from guideHistory where scope=? and id=? and seq not in (select seq from guideHistory where scope=? and id=? order by seq desc limit 10)',
            )
            .run(scope, id, scope, id)
        }
        staged = this.payloads.store(body)
        this.db
          .prepare('insert or replace into edits values(?,?,?,?,?)')
          .run(id, scope, doc.local ? doc.path : null, staged, randomUUID())
        this.chunk(doc.path, body)
      }
      const result = doc.local && body === null ? null : this.read(id)
      this.db.exec('commit')
      if (old) this.payloads.discard(String(old))
      this.finder.clear()
      this.cachedCount = undefined
      return result
    } catch (e) {
      this.db.exec('rollback')
      if (staged) this.payloads.discard(staged)
      throw e
    }
  }
  private cachedCount?: number
  count() {
    return (this.cachedCount ??= Number(
      this.db.prepare('select count(distinct path) n from guides').get()!.n,
    ))
  }
  rebuild(primary: string, shared = '', types: string[] = ['md', 'txt'], scope = '') {
    const hadPrimary = !!this.db
      .prepare("select 1 from sources where original is not null and path not like 'Shared/%' limit 1")
      .get()
    const previousFiles =
      this.payloads.mode === 'files'
        ? this.db.prepare('select original from sources where original is not null').all()
        : []
    const stagedFiles: string[] = []
    let root = ''

    let bytes = 0
    const visit = (file: string) => {
      if (/(?:^|[\\/])[^\\/]+[.]sqlite[.]payloads(?:[\\/]|$)/i.test(file)) return
      const stat = lstatSync(file)
      if (stat.isSymbolicLink() || /(^|[\\/])skill\.md$/i.test(file)) return
      if (stat.isDirectory()) {
        for (const f of readdirSync(file).sort())
          if (
            !f.startsWith('.') &&
            !['node_modules', 'state', 'tmp', 'dist', 'output', 'review'].includes(f)
          )
            visit(join(file, f))
        return
      }
      if (
        !stat.isFile() ||
        !/[.](md|txt)$/i.test(file) ||
        !types.includes(file.split('.').pop()!.toLowerCase()) ||
        stat.size > 1_000_000
      )
        return
      bytes += stat.size
      if (bytes > 50_000_000) throw Error('Choose a smaller folder (50 MB of text maximum).')
      const path = (root === shared ? 'Shared/' : '') + relative(root, file)
      const id = createHash('sha256')
        .update(JSON.stringify([scope, file, path]))
        .digest('hex')
      const original = readFileSync(file, 'utf8')
      const stored = this.payloads.store(original)
      if (this.payloads.mode === 'files') stagedFiles.push(stored)
      this.db.prepare('insert into sources values(?,?,?)').run(id, path, stored)
      const row = this.db.prepare('select body from edits where id=?').get(id)
      this.chunk(path, row ? this.payloads.read(String(row.body)) : original)
    }
    this.db.exec('begin')
    try {
      this.db.exec('delete from guides;delete from sources')
      for (const row of this.db
        .prepare('select id,path,body from edits where scope=? and path is not null')
        .all(scope)) {
        this.db.prepare('insert into sources values(?,?,null)').run(row.id, row.path)
        this.chunk(String(row.path), this.payloads.read(String(row.body)))
      }
      for (root of new Set(types.length ? [primary, shared].filter(Boolean) : [])) {
        const previous = bytes
        if (!isAbsolute(root) || !lstatSync(root).isDirectory())
          throw Error('Use an absolute folder path.')
        if (
          existsSync(join(root, 'knowledge')) &&
          (existsSync(join(root, 'scripts')) || existsSync(join(root, 'state', 'scan.sqlite')))
        ) {
          for (const f of [
            'knowledge',
            'AGENTS.md',
            ...readdirSync(root).filter(
              (name) => /^[a-z0-9_-]+-guidance\.md$/i.test(name) && lstatSync(join(root, name)).isFile(),
            ),
          ])
            if (existsSync(join(root, f))) visit(join(root, f))
        } else visit(root)
        if (
          previous === bytes &&
          types.length === 2 &&
          (root !== primary || hadPrimary || readdirSync(root).some((name) => !name.startsWith('.')))
        )
          throw Error('No Markdown or text documents found.')
      }
      this.db.exec('commit')
      for (const row of previousFiles) this.payloads.discard(String(row.original))
      this.finder.clear()
      this.cachedCount = undefined
    } catch (e) {
      this.db.exec('rollback')
      for (const file of stagedFiles) this.payloads.discard(file)
      throw e
    }
    return this.count()
  }
  search(t: Ticket): Evidence[] {
    const text = t.subject + ' ' + t.messages.findLast((m) => m.role === 'customer')?.text
    const words = [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu))]
      .filter((w) => !stop.has(w))
      .slice(0, 40)
    if (!words.length) return []
    const rows = this.db
      .prepare(
        `select title,body as text,path from guides where guides match ? order by bm25(guides,5,1,0)`,
      )
      .iterate(words.map((w) => '"' + w + '"').join(' OR '))
    const hits: Evidence[] = []
    for (const row of rows) {
      if (!allowedGuide(String(row.path), t.department)) continue
      hits.push({ title: String(row.title), text: String(row.text), path: String(row.path) })
      if (hits.length === 9) break
    }
    return hits
  }
}
