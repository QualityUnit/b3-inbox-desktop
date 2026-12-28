import { Conflict, lifetime, transition } from './transition'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { storageKey, isSealed, operation, type Operation, type Key, type RecordData } from './protocol'
import { z } from 'zod'
const field = z.string().min(1).max(512)
export const grants = z
  .array(
    z.object({
      token: z.string().min(32),
      agent: field,
      host: field,
      departments: z.array(field).min(1),
    }),
  )
  .min(1)
type Grant = z.infer<typeof grants>[number]

export class Board {
  constructor(private db: DatabaseSync) {
    db.exec(`pragma secure_delete=ON;pragma busy_timeout=2000;
 create table if not exists drafts(host text,department text,id text,revision text,version integer,author text,updated integer,state text,body text,claim text,primary key(host,department,id,revision))`)
  }
  sweep() {
    this.db
      .prepare("delete from drafts where state='draft' and id not like 'k.%' and updated<?")
      .run(Date.now() - lifetime)
  }
  private get(k: Key) {
    return this.db
      .prepare(
        'select id,revision,version,author,updated,state,body from drafts where host=? and department=? and id=? and revision=?',
      )
      .get(k.host, k.department, k.id, k.revision) as RecordData | undefined
  }
  apply(agent: string, input: Operation) {
    if (input.op === 'read') return input.keys.flatMap((k) => this.get(storageKey(k)) ?? [])
    this.db.exec('begin immediate')
    try {
      const k = storageKey(input.key),
        r = this.get(k)
      const secret = this.db
        .prepare('select claim from drafts where host=? and department=? and id=? and revision=?')
        .get(k.host, k.department, k.id, k.revision)
      const { version, updated, state, body, claim } = transition(
        agent,
        input,
        r && { ...r, claim: secret?.claim as string },
      )
      this.db
        .prepare('insert or replace into drafts values(?,?,?,?,?,?,?,?,?,?)')
        .run(k.host, k.department, k.id, k.revision, version, agent, updated, state, body, claim ?? '')
      const result = this.get(k)!
      this.db.exec('commit')
      return claim ? { ...result, claim } : result
    } catch (e) {
      this.db.exec('rollback')
      throw e
    }
  }
}
export function createBoardServer(db: DatabaseSync, config: Grant[], sealedOnly = true) {
  const acl = grants.parse(config)
  if (new Set(acl.map((g) => g.token)).size !== acl.length)
    throw Error('Use one unique token per agent and account.')
  const board = new Board(db)
  board.sweep()
  const timer = setInterval(() => board.sweep(), 3600000)
  timer.unref()
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json')
    const fail = (status: number) => res.writeHead(status).end('{}')
    if (req.method !== 'POST' || req.url !== '/v1/drafts') return fail(404)
    const g = acl.find((x) => req.headers.authorization === 'Bearer ' + x.token)
    if (!g) return fail(401)
    try {
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        size += chunk.length
        if (size > 400000) return fail(413)
        chunks.push(chunk)
      }
      const input = operation.parse(JSON.parse(Buffer.concat(chunks).toString()))
      if (sealedOnly && !isSealed(input)) return fail(400)
      const keys = input.op === 'read' ? input.keys : [input.key]
      if (!keys.length || keys.some((k) => k.host !== g.host || !g.departments.includes(k.department)))
        return fail(403)
      res.end(JSON.stringify(board.apply(g.agent, input)))
    } catch (e) {
      fail(e instanceof Conflict ? 409 : 400)
    }
  })
  server.on('close', () => clearInterval(timer))
  return server
}
