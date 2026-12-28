import type { Ticket } from '../types'
import { z } from 'zod'
const text = z.string().trim().min(1).max(12000)
export const sample = z.strictObject({
  question: text,
  answer: text,
  subject: z.string().max(512).default(''),
  department: z.string().max(256).default(''),
})
export type Sample = z.infer<typeof sample>
export function pair(t: Ticket): Sample | undefined {
  const question: string[] = []
  for (const m of t.messages) {
    if (m.role === 'customer') question.push(m.text)
    if (m.role === 'agent' && question.length) {
      const checked = sample.safeParse({
        subject: t.subject,
        department: t.department,
        question: question.join('\n'),
        answer: m.text,
      })
      return checked.data
    }
    if (m.role === 'agent') break
  }
}
export type Outcome = {
  searches?: import('../types').KnowledgeQuery[]
  evidenceRevision?: string
  verdict: 'match' | 'partial' | 'different' | 'gap' | 'unscorable' | 'error'
  reason: string
  virtual: string
  refs: string[]
}
export function metrics(results: Outcome[]) {
  const scored = results.filter((x) => !['unscorable', 'error'].includes(x.verdict))
  const matches = scored.filter((x) => x.verdict === 'match').length
  return {
    matches,
    scored: scored.length,
    excluded: results.length - scored.length,
    percent: scored.length ? Math.round((1000 * matches) / scored.length) / 10 : null,
  }
}
