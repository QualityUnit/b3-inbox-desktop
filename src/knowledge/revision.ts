import { createHash } from 'node:crypto'
import { sample, type Sample } from './samples'
import type { Ticket, Settings, Evidence } from '../types'

export function caseTicket(s: Settings, { question, subject, department }: Sample): Ticket {
  if (s.department && department !== s.department) throw Error('Use cases from this department.')
  return {
    id: 'test',
    revision: '',
    source: s.mode,
    customer: '',
    updatedAt: '',
    subject,
    department,
    messages: [{ role: 'customer', text: question }],
  }
}

// Fingerprint the actual ranked context, including skills and excerpts. This
// also detects newly relevant evidence for previous no-match cases.
export function evidenceRevision(refs: Evidence[]) {
  return createHash('sha256').update(JSON.stringify(refs)).digest('hex')
}
export function guideRevisions(s: Settings, raw: unknown, lookup: (t: Ticket) => Evidence[]) {
  const tickets = sample
    .array()
    .max(100)
    .parse(raw)
    .map((c) => caseTicket(s, c))
  return tickets.map((t) => evidenceRevision(lookup(t)))
}
