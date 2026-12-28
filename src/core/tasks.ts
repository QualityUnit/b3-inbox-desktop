import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
export const jobs = ['sync', 'index', 'draft'] as const
export type Job = (typeof jobs)[number]
export const job = z.enum(jobs)
const minutes = z
  .number()
  .int()
  .min(0)
  .max(43200)
  .refine((n) => n === 0 || n >= 5)
export type Schedule = { task: Job; minutes: number; next: number; last?: number; status?: string }
export class Tasks {
  private running = false
  constructor(private db: DatabaseSync) {
    db.exec('create table if not exists schedules(task text primary key, data text not null)')
    if (!db.prepare('select 1 from schedules limit 1').get()) {
      this.set('sync', 5)
      this.set('index', 0)
      this.set('draft', 0)
    }
  }
  list() {
    return this.db
      .prepare('select data from schedules order by rowid')
      .all()
      .map((row) => JSON.parse(String(row.data)) as Schedule)
  }
  private store(item: Schedule) {
    this.db
      .prepare('insert into schedules values(?,?) on conflict(task) do update set data=excluded.data')
      .run(item.task, JSON.stringify(item))
  }
  set(task: Job, interval: number, now = Date.now()) {
    const m = minutes.parse(interval)
    this.store({ task: job.parse(task), minutes: m, next: m ? now + m * 60000 : 0 })
  }
  async tick(run: (task: Job) => Promise<string>, now = Date.now()) {
    if (this.running) return
    const due = this.list()
      .filter((t) => t.minutes && t.next <= now)
      .sort((a, b) => a.next - b.next)[0]
    if (!due) return
    this.running = true
    try {
      const next = now + due.minutes * 60000
      this.store({ ...due, last: now, next, status: 'Started' })
      let status
      try {
        status = await run(job.parse(due.task))
      } catch {
        status = 'Failed · check account and sources'
      }
      if (this.list().find((t) => t.task === due.task)?.last === now)
        this.store({ ...due, next, last: now, status })
    } finally {
      this.running = false
    }
  }
}
