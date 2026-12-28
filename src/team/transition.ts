import { randomInt, randomUUID } from 'node:crypto'
import type { Operation, RecordData } from './protocol'

export class Conflict extends Error {}
type Write = Exclude<Operation, { op: 'read' }>
export type StoredDraft = RecordData & { claim?: string }
export const lifetime = 7 * 86400000

// Both stores compare and replace the observed version atomically.
export function transition(agent: string, input: Write, r?: StoredDraft): StoredDraft {
  let body = '',
    state: RecordData['state'],
    claim: string | undefined
  switch (input.op) {
    case 'save':
      if ((r && r.state !== 'draft') || input.version !== (r?.version ?? 0) || !input.body.trim())
        throw new Conflict()
      body = input.body
      state = 'draft'
      break
    case 'claim':
      if (r?.state !== 'draft' || r.version !== input.version) throw new Conflict()
      state = 'sending'
      claim = randomUUID()
      break
    case 'invalidate':
      if (r && r.state !== 'draft') throw new Conflict()
      state = 'superseded'
      break
    default:
      if (r?.state !== 'sending' || r.author !== agent || r.claim !== input.claim) throw new Conflict()
      state = input.op
  }
  return {
    id: input.key.id,
    revision: input.key.revision,
    author: agent,
    version: r ? r.version + 1 : randomInt(1, 2 ** 45),
    updated: Date.now(),
    state,
    body,
    ...(claim ? { claim } : {}),
  }
}
