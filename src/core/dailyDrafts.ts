import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
export const optionalDailyLimit = z.number().int().min(1).max(10000).optional()

// One counter per account database and UTC day, shared by every AI provider.
// Reserve before starting a request, since even a timeout may have been billed.
export class DailyDrafts {
  constructor(private db: DatabaseSync) {
    db.exec('create table if not exists dailyDrafts(day text primary key,attempts integer not null)')
  }
  used(now = new Date()) {
    return Number(
      this.db.prepare('select attempts from dailyDrafts where day=?').get(now.toISOString().slice(0, 10))
        ?.attempts ?? 0,
    )
  }
  reserve(limit?: number, now = new Date()) {
    const cap = optionalDailyLimit.parse(limit) ?? Number.MAX_SAFE_INTEGER
    const result = this.db
      .prepare(
        'insert into dailyDrafts values(?,1) on conflict(day) do update set attempts=attempts+1 where attempts<?',
      )
      .run(now.toISOString().slice(0, 10), cap)
    return result.changes === 1
  }
}
