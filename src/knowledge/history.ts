import { DatabaseSync } from 'node:sqlite'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { join, isAbsolute } from 'node:path'
import { readdirSync, lstatSync, readFileSync } from 'node:fs'
import type { Settings, Ticket, Evidence } from '../types'

const topics: Record<string, RegExp> = {
  payout: /mass pay|pay affiliates|payout/i,
  attribution: /lifetime commission|subaffiliate|parent affiliate|multi.?tier/i,
  tracking: /tracking (code|pixel|script)|sale tracking|click tracking/i,
  mail: /forwarding|smtp|imap|mail outbox|not delivered|spf record|dkim/i,
  social: /facebook|instagram|whatsapp/i,
  calls: /voip|sip trunk|call routing|ivr|call recording/i,
  chat: /chat (button|invitation|widget)/i,
  access: /two.factor|2fa|reset password|password reset/i,
  automation: /time rule|automation rule|sla level|webhook/i,
  billing: /invoice|refund|billing|subscription|pricing/i,
  migration: /migrat|import tickets/i,
  marketing: /link exchange|backlink|link insertion|guest post|link placement/i,
  demo: /demo call|book a demo|schedule a demo/i,
}
export type Signal = { topic: string; article: string; cases: number }
type Range = Pick<Settings, 'historyMonths' | 'historyFrom' | 'historyTo'>
type Progress = { found: number; processed: number; cases: number; replies: number }
export type Report = {
  found?: number
  until?: string
  updated: string
  since: string
  cases: number
  replies: number
  monthly?: Record<string, Record<string, number>>
  signals: Signal[]
}
export function cutoff(now: Date, months = 24) {
  if (!Number.isInteger(months) || months < 1 || months > 1200) throw Error('Invalid number of months.')
  const lower = new Date(now)
  lower.setUTCMonth(now.getUTCMonth() - months + 1, 0)
  lower.setUTCDate(Math.min(now.getUTCDate(), lower.getUTCDate()))
  return lower.toISOString().slice(0, 19) + 'Z'
}
export function aggregate(
  file: string,
  now = new Date(),
  range: Range = {},
  progress?: (p: Progress) => void,
): Report {
  const updated = now.toISOString().slice(0, 19) + 'Z'
  const since = range.historyFrom
    ? range.historyFrom + 'T00:00:00Z'
    : range.historyTo
      ? '0001-01-01T00:00:00Z'
      : cutoff(now, range.historyMonths)
  const until =
    range.historyTo && range.historyTo < updated.slice(0, 10) ? range.historyTo + 'T23:59:59Z' : updated
  if (since > until) throw Error('Invalid ticket date range.')
  let found = 0,
    processed = 0,
    last = 0
  const db = new DatabaseSync(file, { readOnly: true })
  const cases = new Set<string>(),
    pairs = new Map<string, Set<string>>()
  const monthly: NonNullable<Report['monthly']> = {}
  const seen = new Set<string>()
  let replies = 0
  try {
    db.exec('pragma query_only=ON; pragma trusted_schema=OFF; pragma busy_timeout=2000')
    db.exec('begin')
    const filter = "f.created between ? and ? and strftime('%Y-%m-%dT%H:%M:%SZ',f.created)=f.created"
    found = Number(db.prepare('select count(*) n from api_found f where ' + filter).get(since, until)!.n)
    progress?.({ found, processed, cases: 0, replies: 0 })
    const query =
      db.prepare(`select f.ticket,f.created,r.ticket as eligible,r.topics,r.articles from api_found f
    left join outgoing o on o.ticket=f.ticket and o.created=f.created and (o.n>0 or o.chat=1)
    left join replies r on r.ticket=o.ticket and r.author='agent'
    and not exists(select 1 from excluded e where e.ticket=f.ticket)
    and r.stamp between f.created and ? and strftime('%Y-%m-%dT%H:%M:%SZ',r.stamp)=r.stamp
    where ${filter} order by f.created,f.ticket`)
    let previous: string | undefined
    for (const r of query.iterate(updated, since, until)) {
      const ticket = String(r.ticket)
      if (previous !== ticket) {
        if (previous !== undefined) processed++
        if (processed && Date.now() - last >= 150) {
          progress?.({ found, processed, cases: cases.size, replies })
          last = Date.now()
        }
        seen.clear()
        previous = ticket
      }
      if (r.eligible === null) continue
      const bucket = (monthly[String(r.created).slice(0, 7)] ??= {})
      if (!cases.has(ticket)) bucket.total = (bucket.total || 0) + 1
      cases.add(ticket)
      replies++
      for (const topic of String(r.topics).split(',')) {
        if (topic !== 'kb' && !Object.hasOwn(topics, topic)) continue
        if (topic !== 'kb' && !seen.has(topic)) {
          if (!seen.size) bucket.tagged = (bucket.tagged || 0) + 1
          seen.add(topic)
          bucket[topic] = (bucket[topic] || 0) + 1
        }
        for (const article of String(r.articles).split(',')) {
          if (!/^\d{6}$/.test(article)) continue
          const key = topic + ':' + article
          if (!pairs.has(key)) pairs.set(key, new Set())
          pairs.get(key)!.add(ticket)
        }
      }
    }
  } finally {
    db.close()
  }
  progress?.({ found, processed: found, cases: cases.size, replies })
  const signals: Signal[] = []
  for (const [key, ids] of pairs)
    if (ids.size >= 2) {
      const [topic, article] = key.split(':')
      signals.push({ topic, article, cases: ids.size })
    }
  return {
    updated,
    since,
    until,
    found,
    cases: cases.size,
    replies,
    monthly,
    signals: signals.sort((a, b) => b.cases - a.cases),
  }
}
if (!isMainThread && workerData?.task === 'archive') {
  const report = aggregate(workerData.file, new Date(), workerData.range, (progress) =>
    parentPort!.postMessage({ progress }),
  )
  parentPort!.postMessage({ report })
}

type ArchiveSource = Pick<Settings, 'mode' | 'host' | 'department' | 'knowledgeDir' | 'learnHistory'>
export function archive(s: ArchiveSource) {
  if (s.mode !== 'liveagent' || s.department || !s.learnHistory || !isAbsolute(s.knowledgeDir)) return
  const dir = join(s.knowledgeDir, 'state'),
    file = join(dir, 'scan.sqlite'),
    binding = join(dir, 'archive.json')
  try {
    const url = new URL(s.host)
    if (url.protocol !== 'https:' || url.href !== url.origin + '/') return
    if (
      !lstatSync(s.knowledgeDir).isDirectory() ||
      !lstatSync(dir).isDirectory() ||
      !lstatSync(file).isFile()
    )
      return
    // Older exports have no account metadata. Never bypass an explicit binding.
    if (readdirSync(dir).includes('archive.json')) {
      const stat = lstatSync(binding)
      if (
        !stat.isFile() ||
        stat.size > 4096 ||
        JSON.parse(readFileSync(binding, 'utf8')).host !== url.origin
      )
        return
    }
    return file
  } catch {
    return
  }
}
function articleIds(text: string) {
  return [...text.matchAll(/https:\/\/[a-z0-9.-]+(?::\d+)?\/(\d{6})\b/gi)].map((m) => m[1])
}
export function scan(file: string, range: Range = {}, notify?: (p: Progress) => void): Promise<Report> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(join(__dirname, 'knowledge', 'history.cjs'), {
      workerData: { task: 'archive', file, range },
    })
    worker.on('message', (m) => {
      if (m.progress) notify?.(m.progress)
      else resolve(m.report)
    })
    worker.once('error', reject)
    worker.once('exit', () => reject(Error('History worker exited without a result')))
  })
}
export class History {
  report?: Report
  private progress?: Progress
  running = false
  error = ''
  private links = new Map<string, string>()
  constructor(private db: DatabaseSync) {
    db.exec('create table if not exists learning(id integer primary key,report text)')
    const row = db.prepare('select report from learning where id=1').get()
    if (row) this.report = JSON.parse(String(row.report))
    this.mapLinks()
  }
  mapLinks() {
    this.links.clear()
    for (const row of this.db
      .prepare("select path,body from guides where path not like 'Shared/%' and body like '%https://%'")
      .iterate()) {
      for (const id of articleIds(String(row.body))) this.links.set(id, String(row.path))
    }
  }
  reset() {
    this.db.exec('delete from learning')
    this.progress = undefined
    this.report = undefined
    this.error = ''
  }
  async refresh(s: Settings, force = false) {
    if (this.running) return
    const file = archive(s)
    if (!file) {
      this.reset()
      if (s.learnHistory) this.error = 'Check the primary knowledge folder and archive account.'
      return
    }
    if (!force && this.report?.monthly && Date.now() - Date.parse(this.report.updated) < 3600000) return
    this.progress = undefined
    this.running = true
    try {
      const report = await scan(
        file,
        { historyMonths: s.historyMonths, historyFrom: s.historyFrom, historyTo: s.historyTo },
        (p) => {
          this.progress = p
        },
      )
      this.db.prepare('insert or replace into learning values(1,?)').run(JSON.stringify(report))
      this.report = report
      this.error = ''
    } catch {
      this.reset()
      this.error = 'Cannot read the historical index. Check its location and schema.'
    } finally {
      this.running = false
    }
  }
  summary() {
    const r = this.report
    const matches = r?.signals.filter((x) => this.links.has(x.article)) || []
    return {
      running: this.running,
      progress: this.running
        ? this.progress
        : r
          ? {
              found: r.found ?? r.cases,
              processed: r.found ?? r.cases,
              cases: r.cases,
              replies: r.replies,
            }
          : undefined,
      monthly: r?.monthly,
      until: r?.until,
      error: this.error,
      cases: r?.cases || 0,
      replies: r?.replies || 0,
      updated: r?.updated,
      since: r?.since,
      matched: matches.length,
      top: matches.slice(0, 8).map((x) => ({ ...x, path: this.links.get(x.article)! })),
    }
  }
  rank(ticket: Ticket, entries: Evidence[]) {
    const r = this.report
    if (!r || Date.now() - Date.parse(r.updated) > 3600000) return entries.slice(0, 5)
    const text =
      ticket.subject + ' ' + (ticket.messages.findLast((m) => m.role === 'customer')?.text || '')
    const matches = r.signals.filter((x) => x.topic === 'kb' || topics[x.topic]?.test(text))
    return entries
      .map((entry, i) => {
        const ids = new Set(articleIds(entry.text))
        const hit = matches.find((x) => ids.has(x.article) && this.links.has(x.article))
        if (!hit || entry.path.startsWith('Shared/')) return { entry, score: i }
        return {
          entry: {
            ...entry,
            path: entry.path + ' · cited in ' + hit.cases + ' historical cases (' + hit.topic + ')',
          },
          score: i - Math.min(4, Math.log2(hit.cases + 1)),
        }
      })
      .sort((a, b) => a.score - b.score)
      .slice(0, 5)
      .map((x) => x.entry)
  }
}
