import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { key, isSealed, operation, type Operation, type Key, type RecordData } from '../team/protocol'

export const member = z.object({
  url: z.string().regex(/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.mesh\.invalid$/),
  host: z.string().min(1).max(512),
  scope: z.string().min(1).max(512),
})
type Mesh = z.infer<typeof member>
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const author = z.string().trim().min(1).max(512)
const event = z
  .object({
    key,
    parents: z.array(hash).max(9),
    author,
    updated: z.number().int().positive(),
    body: z.string().max(340000),
  })
  .strict()
type Entry = z.infer<typeof event>
const cursor = z
  .object({ generation: z.string().uuid().optional(), after: z.number().int().nonnegative() })
  .strict()
export const query = member.extend({ cursor }).strict()
const page = z
  .object({
    generation: z.string().uuid(),
    rows: z.array(z.object({ seq: z.number().int().positive(), entry: event }).strict()).max(8),
  })
  .strict()
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const version = (hashes: string[]) =>
  1 + Number.parseInt(digest(JSON.stringify(hashes)).slice(0, 13), 16)
const topic = (k: Key) => JSON.stringify([k.id, k.revision])
type Row = { hash: string; data: string; depth: number }
type View = RecordData & { alternatives?: RecordData[] }

// An append-only DAG per opaque ticket revision. Parents always precede children
// in each replica's feed. Only the derived head index is mutable.
export class Log {
  readonly db: DatabaseSync
  readonly generation: string
  constructor(
    path: string,
    private group: Mesh,
  ) {
    const db = (this.db = new DatabaseSync(path))
    try {
      db.exec(`pragma synchronous=FULL;
        create table if not exists identity(id integer primary key,mesh text,generation text);
        create table if not exists changes(seq integer primary key,hash text unique,topic text,depth integer,data text,head integer);
        create index if not exists heads on changes(topic,head,depth,hash);
        create table if not exists cursors(pin text primary key,generation text,seq integer);`)
      const identity = JSON.stringify(member.parse(group))
      db.prepare('insert or ignore into identity values(1,?,?)').run(identity, randomUUID())
      const row = db.prepare('select * from identity where id=1').get()!
      if (row.mesh !== identity) throw Error('Use a separate mesh store for this group.')
      this.generation = String(row.generation)
    } catch (e) {
      db.close()
      throw e
    }
  }
  private check(k: Key) {
    if (k.host !== this.group.host || k.department !== this.group.scope)
      throw Error('Mesh scope mismatch.')
  }
  private atomic<T>(task: () => T) {
    this.db.exec('begin immediate')
    try {
      const result = task()
      this.db.exec('commit')
      return result
    } catch (e) {
      this.db.exec('rollback')
      throw e
    }
  }
  private append(e: Entry) {
    const { key: k, body, parents } = e
    this.check(k)
    const op: Operation = body ? { op: 'save', key: k, version: 0, body } : { op: 'invalidate', key: k }
    if (
      !isSealed(op) ||
      (k.id.startsWith('k.') && parents.length) ||
      parents.some((v, i) => i > 0 && v <= parents[i - 1])
    )
      throw Error('Invalid mesh event.')
    const data = JSON.stringify(e),
      id = digest(data),
      t = topic(k)
    if (this.db.prepare('select 1 from changes where hash=?').get(id)) return
    let depth = 0
    for (const parent of parents) {
      const row = this.db
        .prepare('select depth,data from changes where hash=? and topic=?')
        .get(parent, t)
      if (!row || !JSON.parse(String(row.data)).body) throw Error('Missing or retired mesh parent.')
      depth = Math.max(depth, Number(row.depth) + 1)
      this.db.prepare('update changes set head=0 where hash=?').run(parent)
    }
    this.db
      .prepare('insert into changes(hash,topic,depth,data,head) values(?,?,?,?,1)')
      .run(id, t, depth, data)
  }
  private view(k: Key): { current?: View; parents: string[] } {
    const rows = this.db
      .prepare(
        'select hash,data,depth from changes where topic=? and head=1 order by depth desc,hash desc limit 10',
      )
      .all(topic(k)) as Row[]
    if (!rows.length) return { parents: [] }
    if (rows.length > 9)
      throw Error('Too many concurrent drafts. Review mesh history before continuing.')
    if (k.id.startsWith('k.') && rows.length > 1)
      throw Error('Conflicting immutable guidance. Publish under a new name.')
    const parents = rows.map((r) => r.hash).sort()
    const records = rows.map(({ hash, data }): RecordData => {
      const e = JSON.parse(data) as Entry
      return {
        id: k.id,
        revision: k.revision,
        author: e.author,
        updated: e.updated,
        body: e.body,
        state: e.body ? 'draft' : 'superseded',
        version: version([hash]),
      }
    })
    // Ticket invalidation permanently retires the old source revision.
    const retired = records.find((r) => r.state === 'superseded')
    const current: View = { ...(retired ?? records[0]), version: version(parents) }
    if (!retired && records.length > 1) current.alternatives = records.slice(1)
    return { current, parents }
  }
  call(name: string, input: Operation) {
    const op = operation.parse(input)
    if (!isSealed(op)) throw Error('Mesh requires opaque identifiers and sealed data.')
    if (op.op === 'read') {
      const records: View[] = []
      let bytes = 0
      for (const k of op.keys) {
        this.check(k)
        const { current } = this.view(k)
        if (current) {
          bytes +=
            current.body.length + (current.alternatives ?? []).reduce((n, r) => n + r.body.length, 0)
          if (bytes > 6000000) throw new RangeError('Read fewer mesh records.')
          records.push(current)
        }
      }
      return records
    }
    if (op.op !== 'save' && op.op !== 'invalidate')
      throw Error('Mesh is draft-only. Send claims are unavailable.')
    this.check(op.key)
    return this.atomic(() => {
      const { current, parents } = this.view(op.key)
      if (
        op.op === 'save' &&
        (op.version !== (current?.version ?? 0) || current?.state === 'superseded')
      )
        throw Error('Mesh draft changed. Review all versions before saving.')
      if (current?.state === 'superseded') return current
      this.append(
        event.parse({
          key: op.key,
          parents,
          author: name,
          updated: Date.now(),
          body: op.op === 'save' ? op.body : '',
        }),
      )
      return this.view(op.key).current!
    })
  }
  request(pin: string) {
    const row = this.db.prepare('select * from cursors where pin=?').get(pin)
    return {
      ...member.parse(this.group),
      cursor: { generation: row?.generation as string | undefined, after: Number(row?.seq ?? 0) },
    }
  }
  feed(input: unknown) {
    const q = query.parse(input)
    if (q.url !== this.group.url || q.host !== this.group.host || q.scope !== this.group.scope)
      throw Error('Wrong mesh.')
    const rows = this.db
      .prepare('select seq,data from changes where seq>? order by seq limit 8')
      .all(q.cursor.generation === this.generation ? q.cursor.after : 0)
    return {
      generation: this.generation,
      rows: rows.map((row) => ({ seq: Number(row.seq), entry: JSON.parse(String(row.data)) })),
    }
  }
  receive(pin: string, response: unknown) {
    const { generation, rows } = page.parse(response)
    const previous = this.request(pin).cursor
    let after = previous.generation === generation ? previous.after : 0
    if (!rows.length && previous.generation === generation) return 0
    this.atomic(() => {
      for (const { seq, entry } of rows) {
        if (seq !== after + 1) throw Error('Gap in mesh log.')
        this.append(entry)
        after = seq
      }
      this.db.prepare('insert or replace into cursors values(?,?,?)').run(pin, generation, after)
    })
    return rows.length
  }
}
