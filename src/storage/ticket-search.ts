import type { DatabaseSync } from 'node:sqlite'
import type { Item } from '../types'

// Keep the exact inbox substring semantics, including spaces between fields.
function searchable(t: Item) {
  return [t.customer, t.subject, t.id, t.draft?.group, t.draft?.body, ...t.messages.map((m) => m.text)]
    .join(' ')
    .toLowerCase()
}

// A term without spaces cannot span two fields. Short-circuit broad matches
// without joining and lowercasing the entire conversation for each result.
function matches(t: Item, term: string) {
  if (term.includes(' ')) return searchable(t).includes(term)
  return (
    t.subject?.toLowerCase().includes(term) ||
    t.id.toLowerCase().includes(term) ||
    t.customer?.toLowerCase().includes(term) ||
    t.draft?.group?.toLowerCase().includes(term) ||
    t.messages.some((m) => m.text.toLowerCase().includes(term)) ||
    t.draft?.body?.toLowerCase().includes(term)
  )
}

// With detail=none FTS stores only document membership. Intersect a bounded
// number of quoted trigrams, then verify the literal phrase on the original.
function expression(term: string) {
  if (term.includes('\0') || /[\ud800-\udfff]/u.test(term)) return ''
  const chars = Array.from(term.slice(0, 96).replace(/[\ud800-\udfff]$/u, ''))
  const grams = new Set<string>()
  for (let i = 0; i + 2 < chars.length && grams.size < 16; i++) {
    const gram = chars.slice(i, i + 3).join('')
    grams.add('"' + gram.replaceAll('"', '""') + '"')
  }
  return [...grams].join(' AND ')
}

export class TicketSearch {
  private scope = ''
  private pending = new Map<string, number>()
  private timer?: NodeJS.Immediate
  private disabled = false
  constructor(
    private db: DatabaseSync,
    private items: ReadonlyMap<string, Item>,
  ) {
    // inbox.rowid can change during retention VACUUM. Use stable document
    // numbers. Invalidation shares the inbox transaction, including rollbacks.
    db.exec(`
      create table if not exists ticketDocuments(
        doc integer primary key autoincrement,scope text not null,id text not null,unique(scope,id)
      );
      create virtual table if not exists ticketTerms using fts5(
        body, content='', contentless_delete=1, detail=none, tokenize='trigram case_sensitive 1'
      );
      ${['update', 'delete']
        .map(
          (event) => `
        create trigger if not exists ticketTerms_${event} after ${event} on inbox begin
          delete from ticketTerms where rowid=(select doc from ticketDocuments where scope=old.scope and id=old.id);
          delete from ticketDocuments where scope=old.scope and id=old.id;
        end;
      `,
        )
        .join('')}
    `)
  }

  *load(scope: string) {
    this.pending.clear()
    this.scope = scope
    // Do not materialize a second full inbox while opening a large profile.
    // NOT INDEXED forces rowid seeks. Otherwise SQLite may sort the entire
    // remaining scope by rowid again for every batch.
    const read = this.db.prepare(`
      select i.rowid as cursor,i.data,i.version,d.doc from inbox i not indexed
      left join ticketDocuments d on d.scope=i.scope and d.id=i.id
      where i.scope=? and i.rowid>?
        and not exists(select 1 from hiddenInbox h where h.scope=i.scope and h.id=i.id)
      order by i.rowid limit 128
    `)
    let cursor = 0
    while (true) {
      const rows = read.all(scope, cursor)
      if (!rows.length) return
      for (const row of rows) {
        cursor = Number(row.cursor)
        yield row
      }
    }
  }

  enqueue(id: string, version: number) {
    if (this.disabled) return
    this.pending.set(id, version)
    this.schedule()
  }

  private schedule() {
    if (this.timer || !this.pending.size) return
    this.timer = setImmediate(() => {
      this.timer = undefined
      if (!this.pending.size) return
      try {
        this.batch()
        this.schedule()
      } catch {
        // A full disk or closed database must never invalidate a saved ticket.
        // On reopen, missing mappings automatically enter the backfill again.
        this.disabled = true
        this.pending.clear()
      }
    }).unref()
  }

  private batch() {
    const allocate = this.db.prepare(`
      insert or ignore into ticketDocuments(scope,id)
      select scope,id from inbox where scope=? and id=? and version=? returning doc
    `)
    const write = this.db.prepare('insert into ticketTerms(rowid,body) values(?,?)')
    const start = performance.now()
    this.db.exec('begin immediate')
    try {
      let count = 0
      for (const [id, version] of this.pending) {
        this.pending.delete(id)
        const item = this.items.get(id)
        if (item) {
          const row = allocate.get(this.scope, id, version)
          if (row) write.run(row.doc, searchable(item).replaceAll('\0', ' '))
        }
        if (++count >= 128 || performance.now() - start >= 6) break
      }
      this.db.exec('commit')
    } catch (error) {
      this.db.exec('rollback')
      throw error
    }
  }

  find(query: string): string[] {
    const term = query.trim().toLowerCase()
    if (!term) return [...this.items.keys()]
    const expr = expression(term)
    let ids: Iterable<string> = this.items.keys()
    if (expr && !this.disabled) {
      const candidates = new Set(this.pending.keys())
      const rows = this.db
        .prepare(
          `
        select d.id from ticketTerms join ticketDocuments d on d.doc=ticketTerms.rowid
        where ticketTerms match ? and d.scope=?
      `,
        )
        .iterate(expr, this.scope)
      for (const row of rows) candidates.add(String(row.id))
      ids = candidates
    }
    const result: string[] = []
    for (const id of ids) {
      const item = this.items.get(id)
      if (item && matches(item, term)) result.push(id)
    }
    return result
  }
}
