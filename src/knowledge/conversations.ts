import { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import { plainAccounts } from '../storage/payloads'
import { modes, type Api, type Settings } from '../types'
import { topic } from './concepts'
import { sample, type Sample } from './samples'

type Scope = Pick<Settings, 'mode' | 'host' | 'department'>
const id = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x1f]+$/)
const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })])
const entry = z.object({
  source: z.enum(modes),
  host: z.string().min(1).max(2048),
  id,
  subject: z.string().max(1024).default(''),
  created: date,
  department: z.string().max(256).default(''),
  channel: z.string().max(80).default(''),
  messages: z
    .array(
      z.object({
        role: z.enum(['customer', 'agent', 'assistant', 'note']),
        text: z
          .string()
          .min(1)
          .max(250000)
          .refine((v) => !!v.trim() && !v.includes('\0')),
        at: date.optional(),
      }),
    )
    .min(1)
    .max(5000),
})
type Thread = z.infer<typeof entry>
type Card = {
  id: string
  subject: string
  created: string
  department: string
  cluster: string
  n: number
  pending: boolean
}
export type ArchiveResult = {
  total: number
  pending: number
  rows: Card[]
  thread?: Thread
  suggestion?: string
  samples?: Sample[]
  imported?: number
  skipped?: number
}
const request = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('import'),
    rows: z.array(z.unknown()).min(1).max(64),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  }),
  z.strictObject({
    op: z.literal('list'),
    offset: z.number().int().min(0).max(10000000),
    pending: z.boolean(),
  }),
  z.strictObject({ op: z.literal('read'), id }),
  z.strictObject({ op: z.literal('dismiss'), id }),
  z.strictObject({ op: z.literal('samples'), department: z.string().max(256) }),
  z.strictObject({ op: z.literal('clear'), confirm: z.literal(true) }),
])
declare module '../types' {
  interface Api {
    conversations(accountId: string, input: z.input<typeof request>): Promise<ArchiveResult>
  }
}

// Controlled topic vocabulary keeps personal names and incidental words off shared screens.
const topics: [string, string, RegExp][] = [
  ['billing', 'Billing', /\b(invoice|refund|billing|subscription|pricing|charge|receipt)s?\b/i],
  [
    'mail',
    'Email delivery',
    /\b(smtp|imap|mail outbox|not delivered|spf record|dkim|email forwarding)\b/i,
  ],
  ['access', 'Account access', /\b(two.factor|2fa|reset password|password reset|login|sign in)\b/i],
  ['tracking', 'Tracking', /\b(tracking (code|pixel|script)|sale tracking|click tracking)\b/i],
  ['marketing', 'Marketing', /\b(link exchange|backlink|link insertion|guest post|link placement)s?\b/i],
  ['payout', 'Affiliate payouts', /\b(mass pay|pay affiliates|payouts?)\b/i],
  ['migration', 'Migration', /\b(migrat\w*|import tickets)\b/i],
  ['social', 'Social channels', /\b(facebook|instagram|whatsapp)\b/i],
  ['chat', 'Chat', /\bchat (button|invitation|widget)\b/i],
  ['calls', 'Calls', /\b(voip|sip trunk|call routing|ivr|call recording)\b/i],
  ['automation', 'Automation', /\b(time rule|automation rule|sla level|webhook)s?\b/i],
  ['demo', 'Demo requests', /\b(demo call|book a demo|schedule a demo)\b/i],
  ['attribution', 'Attribution', /\b(lifetime commission|subaffiliate|parent affiliate|multi.?tier)\b/i],
]
function classify(t: Thread) {
  const customer = t.messages
    .filter((m) => m.role === 'customer')
    .map((m) => m.text)
    .join('\n')
  const replies = t.messages.filter((m) => m.role === 'agent' || m.role === 'assistant')
  const scores = topics
    .map(([name, , pattern]) => ({ name, n: replies.filter((m) => pattern.test(m.text)).length }))
    .sort((a, b) => b.n - a.n)
  const query = t.subject + ' ' + customer
  const cluster =
    topic({ subject: t.subject, text: customer, group: '' }) ||
    topics.find(([, , pattern]) => pattern.test(query))?.[1] ||
    'Ungrouped'
  return {
    cluster,
    tag: scores[0].n ? scores[0].name : '',
    preview: customer.slice(0, 240),
    n: replies.length,
  }
}
// Only suggest an explicit question followed by a human response. Do not mix in notes or bots.
function humanAnswer(t: Thread): Sample | undefined {
  const questions: string[] = []
  for (const m of t.messages) {
    if (m.role === 'customer') questions.push(m.text)
    if (m.role === 'assistant') questions.length = 0
    if (m.role === 'agent' && questions.length) {
      const checked = sample.safeParse({
        subject: t.subject,
        department: t.department,
        question: questions.join('\n'),
        answer: m.text,
      })
      if (checked.success) return checked.data
      questions.length = 0
    }
  }
}
function suggestion(t: Thread) {
  const pair = humanAnswer(t)
  if (!pair) return
  const clean = (s: string) =>
    s
      .slice(0, 1800)
      .split(/\n(?:>|--\s*$|On .{1,160} wrote:|From:)/im, 1)[0]
      .replace(/https?:\/\/\S+|\S+@\S+|\b[\w-]{25,}\b|\+?\d[\d ().-]{5,}\d/gi, '[redacted]')
      .replace(/^.*\b(?:password|secret|api key|token)\s*[:=].*$/gim, '[redacted]')
      .trim()
  const q = clean(pair.question),
    a = clean(pair.answer)
  if (q && a) return '## Question\n\n' + q + '\n\n## Answer\n\n' + a
}
function init(db: DatabaseSync) {
  db.exec(`create table if not exists conversationArchive(
 scope text not null,id text not null,created text not null,department text not null,
 subject text not null,preview text not null,channel text not null,n integer not null,
 tag text not null,cluster text not null,pending integer not null,eligible integer not null,body text not null,
 primary key(scope,id));
 create index if not exists convByTag on conversationArchive(scope,tag,created);
 create index if not exists convByCluster on conversationArchive(scope,cluster,created);
 create index if not exists convByDate on conversationArchive(scope,created,id);
 create index if not exists convPending on conversationArchive(scope,pending,created,id)`)
}
const key = (s: Scope) => JSON.stringify([s.mode, s.host, s.department])
export function conversationRequest(db: DatabaseSync, s: Scope, input: unknown): ArchiveResult {
  if (s.mode === 'demo' || !s.host || plainAccounts.has(db))
    throw Error('Use an encrypted helpdesk account.')
  const parsed = request.safeParse(input)
  if (!parsed.success) throw Error('Invalid conversation request.')
  const req = parsed.data,
    scope = key(s)
  const result: ArchiveResult = { total: 0, pending: 0, rows: [] }
  init(db)
  if (req.op === 'import') {
    if (req.from && req.to && req.from > req.to) throw Error('Invalid date range.')
    const insert = db.prepare(
      `insert into conversationArchive(scope,id,created,department,subject,preview,channel,n,tag,cluster,pending,eligible,body) values(?,?,?,?,?,?,?,?,?,?,?,?,?) on conflict(scope,id) do nothing`,
    )
    let bytes = 0
    result.imported = 0
    db.exec('begin immediate')
    try {
      for (const raw of req.rows) {
        const validated = entry.safeParse(raw)
        if (!validated.success) throw Error('Invalid ticket. Check fields, dates and message roles.')
        const t = validated.data,
          body = JSON.stringify(t)
        if ((bytes += Buffer.byteLength(body)) > 2_000_000)
          throw Error('Conversation batch exceeds 2 MB.')
        if (t.source !== s.mode || t.host !== s.host || (s.department && s.department !== t.department))
          throw Error('Account or department mismatch.')
        const day = new Date(t.created).toISOString().slice(0, 10)
        if ((req.from && day < req.from) || (req.to && day > req.to)) continue
        const { tag, cluster, preview, n } = classify(t)
        result.imported += Number(
          insert.run(
            scope,
            t.id,
            day,
            t.department,
            t.subject,
            preview,
            t.channel,
            n,
            tag,
            cluster,
            Number(!!suggestion(t)),
            Number(!!humanAnswer(t)),
            body,
          ).changes,
        )
      }
      db.exec('commit')
    } catch (error) {
      db.exec('rollback')
      throw error
    }
    result.skipped = req.rows.length - result.imported
    return result
  }
  if (req.op === 'samples') {
    if (s.department && req.department && s.department !== req.department)
      throw Error('Use cases from this department.')
    const department = s.department || req.department
    const ids = db
      .prepare(
        "select id from conversationArchive where scope=? and eligible=1 and (?='' or department=?) order by created desc,id desc limit 100",
      )
      .all(scope, department, department)
    const read = db.prepare('select body from conversationArchive where scope=? and id=?')
    result.samples = ids.flatMap(
      (row) => humanAnswer(JSON.parse(String(read.get(scope, row.id)!.body))) ?? [],
    )
    return result
  }
  if (req.op === 'clear') db.prepare('delete from conversationArchive where scope=?').run(scope)
  if (req.op === 'dismiss')
    db.prepare('update conversationArchive set pending=0 where scope=? and id=?').run(scope, req.id)
  if (req.op === 'read') {
    const stored = db
      .prepare('select body,pending from conversationArchive where scope=? and id=?')
      .get(scope, req.id)
    if (!stored) throw Error('Conversation unavailable.')
    const thread = entry.parse(JSON.parse(String(stored.body)))
    return { ...result, thread, suggestion: stored.pending ? suggestion(thread) : undefined }
  }
  const totals = db
    .prepare(
      'select count(*) total,coalesce(sum(pending),0) pending from conversationArchive where scope=?',
    )
    .get(scope)!
  result.total = Number(totals.total)
  result.pending = Number(totals.pending)
  if (req.op === 'list')
    result.rows = db
      .prepare(
        `select id,subject,department,created,n,cluster,pending from conversationArchive where scope=? ${req.pending ? 'and pending=1' : ''} order by created desc,id desc limit 10 offset ?`,
      )
      .all(scope, req.offset)
      .map((r) => ({
        id: String(r.id),
        subject: String(r.subject),
        department: String(r.department),
        created: String(r.created),
        n: Number(r.n),
        cluster: String(r.cluster),
        pending: !!r.pending,
      }))
  return result
}

// Full exports override matching legacy previews while present. Deleting the import restores
// the previous view without modifying the original localArchive, inbox or knowledge tables.
export function archiveView(
  db: DatabaseSync,
  s: Scope,
  mode: string,
  label?: string,
  offset = 0,
): Awaited<ReturnType<Api['archiveMap']>> {
  const empty = { groups: [], rows: [] }
  if (s.mode === 'demo' || !s.host || plainAccounts.has(db)) return empty
  const field = z.enum(['tag', 'cluster']).parse(mode)
  const exists = db.prepare("select 1 from sqlite_master where type='table' and name=?")
  const legacy = !s.department && s.mode === 'liveagent' && exists.get('localArchive')
  const imported = exists.get('conversationArchive')
  if (!legacy && !imported) return empty
  const queries: string[] = [],
    args: (string | number)[] = []
  if (imported) {
    queries.push(
      `select id,created,department,subject,preview,n,channel,${field} label from conversationArchive where scope=? and ${field === 'tag' ? 'n>0' : "cluster!=''"}`,
    )
    args.push(key(s))
  }
  if (legacy) {
    queries.push(
      `select coalesce(nullif(code,''),id) id,created,department,subject,preview,json_array_length(replies) n,coalesce(json_extract(replies,'$[0][0]'),'') channel,${field} label from localArchive as a where host=? and ${field === 'tag' ? "replies!='[]'" : "cluster!=''"} ${imported ? 'and not exists(select 1 from conversationArchive c where c.scope=? and c.id=a.id)' : ''}`,
    )
    args.push(s.host)
    if (imported) args.push(key(s))
  }
  const sql = 'with archive as (' + queries.join(' union all ') + ') '
  if (label === undefined) {
    const groups = db
      .prepare(sql + 'select label,count(*) n from archive group by label order by n desc,label')
      .all(...args)
    return { groups: groups.map((g) => ({ label: String(g.label), n: Number(g.n) })), rows: [] }
  }
  const rows = db
    .prepare(sql + 'select * from archive where label=? order by created desc,id limit 40 offset ?')
    .all(...args, z.string().max(200).parse(label), z.number().int().min(0).parse(offset))
  return {
    groups: [],
    rows: rows.map((r) => ({
      id: String(r.id),
      created: String(r.created),
      department: String(r.department),
      subject: String(r.subject),
      preview: String(r.preview),
      n: Number(r.n),
      channel: String(r.channel),
    })),
  }
}
