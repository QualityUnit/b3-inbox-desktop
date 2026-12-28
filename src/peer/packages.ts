import { type DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  storageKey,
  isSealed,
  record,
  type Key,
  type Operation,
  type RecordData,
} from '../team/protocol'
import { Conflict } from '../team/transition'
import { peerRequest } from './client'

type Scope = { host: string; scope: string }
export type Source = Scope & { url: string; pin: string; token: string }
const page = z
  .array(
    record
      .extend({ state: z.literal('draft'), version: z.literal(1), seq: z.number().int().positive() })
      .strict(),
  )
  .max(8)

// Never store a claim or a draft on a replica. Each package revision is append-only.
export function initPackages(db: DatabaseSync) {
  db.exec(`create table packages(seq integer primary key autoincrement,host text,department text,id text,revision text,author text,updated integer,body text,unique(host,department,id,revision));
    create index package_feed on packages(host,department,seq);
    create table cursors(pin text,host text,department text,seq integer,primary key(pin,host,department));`)
}
const columns = "id,revision,author,updated,body,1 as version,'draft' as state"
export function getPackage(db: DatabaseSync, input: Key) {
  const key = storageKey(input)
  return db
    .prepare(
      'select ' + columns + ' from packages where host=? and department=? and id=? and revision=?',
    )
    .get(key.host, key.department, key.id, key.revision) as RecordData | undefined
}
export function savePackage(
  db: DatabaseSync,
  input: Extract<Operation, { op: 'save' }>,
  agent: string,
  updated = Date.now(),
) {
  const { body, version } = input
  const key = storageKey(input.key)
  if (version !== 0 || !key.id.startsWith('k.') || !isSealed(input)) throw new Conflict()
  db.prepare(
    'insert into packages(host,department,id,revision,author,updated,body) values(?,?,?,?,?,?,?) on conflict(host,department,id,revision) do nothing',
  ).run(key.host, key.department, key.id, key.revision, agent, updated, body)
  const stored = getPackage(db, key)
  if (!stored || stored.body !== body) throw new Conflict()
  return stored
}
export function exportPage(db: DatabaseSync, grant: Scope, after: number) {
  return db
    .prepare(
      'select seq,' +
        columns +
        " from packages where ((host=? and department=?) or (host='' and department='')) and seq>? order by seq limit 8",
    )
    .all(grant.host, grant.scope, after)
}
export async function pullPage(db: DatabaseSync, source: Source) {
  const { url, pin, token, host, scope } = source
  const after = Number(
    db.prepare('select seq from cursors where pin=? and host=? and department=?').get(pin, host, scope)
      ?.seq ?? 0,
  )
  const rows = page.parse(await peerRequest(url, pin, token, '/v1/packages', { after, host, scope }))
  if (!rows.length) return
  db.exec('begin immediate')
  try {
    let seq = after
    for (const r of rows) {
      if (r.seq <= seq) throw Error('Non-monotonic package sequence.')
      savePackage(
        db,
        {
          op: 'save',
          key: { host, department: scope, id: r.id, revision: r.revision },
          version: 0,
          body: r.body,
        },
        r.author,
        r.updated,
      )
      seq = r.seq
    }
    db.prepare('insert or replace into cursors values(?,?,?,?)').run(pin, host, scope, seq)
    db.exec('commit')
  } catch (e) {
    db.exec('rollback')
    throw e
  }
}
