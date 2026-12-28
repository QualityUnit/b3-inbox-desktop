import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Item, Ticket } from '../types'
import type { Payloads } from './payloads'

function fingerprint(scope: string, ticket: Ticket) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        scope,
        ticket.source,
        ticket.department,
        ticket.id,
        ticket.revision,
        ticket.updatedAt,
      ]),
    )
    .digest('hex')
}

export function cutoff(now: number, months: number) {
  const date = new Date(now)
  const day = date.getUTCDate()
  date.setUTCMonth(date.getUTCMonth() - months, 1)
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(day, last))
  return date.getTime()
}

export class Retention {
  constructor(private db: DatabaseSync) {
    db.exec('create table if not exists retiredTickets(fingerprint text primary key) without rowid')
  }
  retired(scope: string, ticket: Ticket) {
    return !!this.db
      .prepare('select 1 from retiredTickets where fingerprint=?')
      .get(fingerprint(scope, ticket))
  }
  clean(scope: string, items: Map<string, Item>, files: Payloads, months: number, now: number) {
    if (!Number.isInteger(months) || months < 1 || months > 120 || scope === 'demo') return 0
    const olderThan = cutoff(now, months)
    const audit = new Map(
      this.db
        .prepare('select id,max(unixepoch(at)) as changed from audit where scope=? group by id')
        .all(scope)
        .map((row) => [String(row.id), Number(row.changed) * 1000]),
    )
    const expired: Item[] = []
    for (const item of items.values()) {
      if (item.status !== 'sent' && item.status !== 'resolved') continue
      const updated = Date.parse(item.updatedAt)
      if (Math.max(updated, item.localChangedAt ?? 0, audit.get(item.id) ?? 0) < olderThan)
        expired.push(item)
    }
    if (!expired.length) return 0
    const remove = this.db.prepare(
      'delete from inbox where scope=? and id=? and version=? returning data',
    )
    const remember = this.db.prepare('insert or ignore into retiredTickets values(?)')
    const removed = new Map<string, string>()
    this.db.exec('begin immediate')
    try {
      for (const item of expired) {
        const row = remove.get(scope, item.id, item.version)
        if (!row) continue
        remember.run(fingerprint(scope, item))
        removed.set(item.id, files.mode === 'files' ? String(row.data) : '')
      }
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
    for (const [id, path] of removed) {
      items.delete(id)
      if (path) files.discard(path)
    }
    // Release unused pages to the OS after a batch, never once per ticket.
    if (removed.size && Number(this.db.prepare('pragma freelist_count').get()?.freelist_count) > 0)
      this.db.exec('vacuum;pragma wal_checkpoint(truncate)')
    return removed.size
  }
}
