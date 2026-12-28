import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import type { Item } from '../types'
import { topic } from './concepts'
import type { Example } from './topics'

export type Entry = Example & { department: string; refs: string[] }
export type Frame = { at: number; entries: Entry[] }
export type Report = { frames: Frame[]; guides: Example[] }
function hash(value: string) {
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}
// Keep comparable token IDs, not customer messages, in the local history.
function features(text: string, group = '') {
  const words = new Set(
    (
      text
        .toLowerCase()
        .replace(/https?:\S+|\S+@\S+/g, '')
        .match(/\p{L}{4,}/gu) || []
    ).slice(0, 48),
  )
  return {
    subject: '',
    group,
    text: [...words]
      .map((w) => hash(w).replace(/[0-9]/g, (n) => String.fromCharCode(103 + Number(n))))
      .join(' '),
  }
}
export class Timeline {
  constructor(private db: DatabaseSync) {
    db.exec(
      'create table if not exists map_frames(scope text,at integer,data text,primary key(scope,at))',
    )
  }
  record(scope: string, items: Item[], at = Date.now()) {
    const entries: Entry[] = items
      .filter((t) => !['sent', 'resolved'].includes(t.status))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, 500)
      .map((t) => {
        const subject = t.subject.slice(0, 300),
          text = t.messages.findLast((m) => m.role === 'customer')?.text.slice(0, 700) || ''
        return {
          id: t.id,
          department: t.department,
          refs: [...new Set(t.evidence.map((e) => hash(e.path)))],
          ...features(subject + ' ' + text, topic({ subject, text, group: t.draft?.group || '' })),
        }
      })
    const data = JSON.stringify(entries)
    this.db.prepare('delete from map_frames where at<?').run(at - 30 * 86400000)
    const last = this.db
      .prepare('select at,data from map_frames where scope=? order by at desc limit 1')
      .get(scope)
    if (last?.data === data) return
    this.db
      .prepare('insert or replace into map_frames values(?,?,?)')
      .run(scope, Math.max(at, Number(last?.at || 0) + 1), data)
    this.db
      .prepare(
        'delete from map_frames where scope=? and at not in (select at from map_frames where scope=? order by at desc limit 60)',
      )
      .run(scope, scope)
  }
  read(scope: string, department: string, samples: Map<string, string>) {
    const frames: Frame[] = []
    let prev = ''
    for (const row of this.db
      .prepare('select at,data from map_frames where scope=? order by at')
      .all(scope)) {
      const entries = (JSON.parse(String(row.data)) as Entry[]).filter(
        (e) => !department || e.department === department,
      )
      const key = JSON.stringify(entries)
      if (key !== prev) frames.push({ at: Number(row.at), entries })
      prev = key
    }
    const guides: Example[] = []
    for (const [path, text] of samples) {
      const match = /(?:^|[\\/])([a-z0-9_-]+)-guidance\.md$/i.exec(path)
      if (
        department &&
        match &&
        match[1].toLowerCase().replace(/[-_]+/g, ' ') !== department.toLowerCase().replace(/[-_]+/g, ' ')
      )
        continue
      const subject = path.split(/[\\/]/).at(-1)!.replace(/[-_]/g, ' ')
      guides.push({
        id: hash(path),
        ...features(subject + ' ' + text, topic({ subject, text, group: '' })),
        subject: path,
      })
    }
    return { frames, guides: guides.slice(0, 500) }
  }
}
