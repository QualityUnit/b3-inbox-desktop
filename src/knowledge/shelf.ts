import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Guide } from '../types'
const folder = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\x00-\x1f]+$/)
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list'), personal: z.boolean() }),
  z.object({ action: z.literal('move'), personal: z.boolean(), id: z.string().min(1), folder }),
  z.object({
    action: z.literal('save'),
    id: z.string(),
    version: z.string(),
    body: z
      .string()
      .max(250000)
      .refine((s) => !!s.trim())
      .nullable(),
  }),
])
export type ShelfRequest = z.infer<typeof request>
export function shelf(
  db: DatabaseSync,
  security: { encrypt(s: string): string; decrypt(s: string): string },
  scope: string,
  owner: string,
  canEdit: boolean,
  exists: (id: string) => void,
  input: unknown,
) {
  const r = request.parse(input)
  db.exec(
    'create table if not exists privateNotes(owner text,id text,version text,content text,primary key(owner,id));create table if not exists guideFolders(scope text,id text,folder text,primary key(scope,id))',
  )
  const personal = r.action === 'save' || r.personal
  const key = JSON.stringify([scope, owner])
  if (!personal && r.action === 'move') {
    if (!canEdit) throw Error('Publisher permission required.')
    exists(r.id)
    db.prepare('insert or replace into guideFolders values(?,?,?)').run(scope, r.id, r.folder)
  }
  if (personal && r.action !== 'list') {
    const old = db.prepare('select * from privateNotes where owner=? and id=?').get(key, r.id)
    if (r.id && (!old || (r.action === 'save' && r.version !== old.version)))
      throw Error('Private guide changed. Reopen it.')
    const id = r.id || randomUUID()
    if (r.action === 'save' && r.body === null)
      db.prepare('delete from privateNotes where owner=? and id=?').run(key, id)
    else {
      const note = old ? JSON.parse(security.decrypt(String(old.content))) : { folder: 'General' }
      if (r.action === 'move') note.folder = r.folder
      else note.body = r.body
      db.prepare('insert or replace into privateNotes values(?,?,?,?)').run(
        key,
        id,
        r.action === 'move' ? String(old!.version) : randomUUID(),
        security.encrypt(JSON.stringify(note)),
      )
    }
  }
  const folders: Record<string, string> = Object.create(null)
  const notes: Guide[] = []
  if (personal)
    for (const row of db
      .prepare('select * from privateNotes where owner=? order by rowid desc')
      .all(key)) {
      const { body, folder } = JSON.parse(security.decrypt(String(row.content)))
      const id = String(row.id)
      folders[id] = folder
      notes.push({
        id,
        version: String(row.version),
        body,
        path:
          body
            .trim()
            .split('\n')[0]
            .replace(/^#+\s*/, '')
            .slice(0, 100) || 'Untitled',
        local: true,
        edited: true,
      })
    }
  else
    for (const row of db.prepare('select * from guideFolders where scope=?').all(scope))
      folders[String(row.id)] = String(row.folder)
  return { canEdit: personal || canEdit, folders, notes }
}
