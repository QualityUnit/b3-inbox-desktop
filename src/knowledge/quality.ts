import type { Evidence } from '../types'

// Local lexical comparison. These labels describe evidence overlap, never
// permission to send or a probability that an answer is correct.
const noise = new Set(
  'a an the and or so then to of in on for by is are were be with you your we our can please it my this that have if from do will could would hi hello thanks thank best regards team'.split(
    ' ',
  ),
)
const particulars =
  /https?:\/\/[^\s<>"\]]+|(?:[$€£¥]\s*)?\d+(?:[.,]\d+)*(?:\s*(?:%|(?:USD|GBP|EUR|days?|months?|hours?|minutes?|weeks?|years?)\b))?/giu
const negated =
  /\b(?:never|not|cannot|no|unavailable|prohibited|forbidden|disabled|denied|ineligible)\b|n['’]t\b/iu
type Passage = {
  text: string
  terms: Set<string>
  facts: Set<string>
  negative: boolean
}

function analyze(text: string): Passage {
  const clean = text.normalize('NFKC')
  const facts = new Set(
    (clean.match(particulars) ?? []).map((s) =>
      /^https?:/i.test(s) ? s.replace(/[.,!?;)]+$/, '') : s.toLowerCase().replace(/\s/g, ''),
    ),
  )
  const tokens =
    clean
      .replace(particulars, ' ')
      .toLowerCase()
      .match(/[\p{L}\p{M}]{2,}/gu) ?? []
  return {
    text,
    facts,
    terms: new Set(tokens.filter((t) => !noise.has(t))),
    negative: negated.test(clean),
  }
}

function passages(text: string, limit: number) {
  const parts: Passage[] = []
  for (const raw of text.split(/\n+|(?<=[.!?。！？])\s+/u)) {
    const line = raw.trim()
    if (!line || /^(hi|dear|hello|regards|best)(?: [\p{L}'-]+){0,2},?$/iu.test(line)) continue
    const part = analyze(line)
    if (part.terms.size > 1 || part.facts.size) parts.push(part)
    if (parts.length > limit) break
  }
  return parts
}

export type Citation = { source: number; excerpt: string }
export type Finding = {
  statement: string
  match?: Citation
  warning?: string
  alternative?: Citation
}
function compare(claim: Passage, passages: (Passage & { source: number })[]): Finding {
  const candidates = []
  const facts = [...claim.facts]
  for (const ref of passages) {
    let count = 0
    for (const token of ref.terms) if (claim.terms.has(token)) count++
    const exact = facts.reduce((n, f) => n + Number(ref.facts.has(f)), 0)
    const missing = claim.facts.size - exact
    if (count < 2 && !(count && facts.length) && !(exact && !claim.terms.size)) continue
    const overlap = count / Math.max(1, claim.terms.size)
    if (overlap < 0.45 && claim.terms.size) continue
    const citation = { source: ref.source, excerpt: ref.text }
    candidates.push({
      citation,
      missing,
      hasFacts: ref.facts.size > 0,
      opposite: ref.negative !== claim.negative,
      overlap,
      exact,
    })
  }
  const ranked = candidates.sort(
    (a, b) => b.exact - a.exact || Number(a.opposite) - Number(b.opposite) || b.overlap - a.overlap,
  )
  const statement = claim.text
  const best = ranked[0]
  if (!best) return { statement, warning: 'No close passage found.' }
  const match = best.citation
  if (best.missing)
    return {
      statement,
      match,
      warning: 'Check the number, time period or link against the original guide.',
    }
  if (best.opposite) return { statement, match, warning: 'Check whether the guide permits this.' }
  const opposite = ranked.find(
    (r) => r.overlap >= 0.7 && ((r.opposite && !r.missing) || (r.missing && r.hasFacts)),
  )
  if (opposite)
    return {
      statement,
      match,
      alternative: opposite.citation,
      warning: 'Sources may disagree. Check which rule applies.',
    }
  if (best.overlap < 0.7)
    return { statement, match, warning: 'Some wording has no close match. Review the extra details.' }
  return { statement, match }
}

// Only explicit, calendar-valid ISO expiry markers count. Ordinary historical
// dates in a guide aren't evidence that its policy has expired.
function pastExpiry(text: string, today: string) {
  const pattern =
    /^(?:[ #*>-]*)(?:expires(?: on)?|valid (?:through|until)|effective until|expiry date)[: ]+([0-9]{4}-[0-9]{2}-[0-9]{2})\b/gim
  for (const [, date] of text.matchAll(pattern)) {
    const ms = Date.parse(date + 'T00:00:00Z')
    if (date < today && Number.isFinite(ms) && new Date(ms).toISOString().startsWith(date)) return true
  }
  return false
}

export function inspectDraft(
  body: string,
  evidence: Evidence[],
  needsInput: boolean,
  today = new Date().toISOString().slice(0, 10),
) {
  const gaps: string[] = []
  const claims = passages(body.slice(0, 8000), 24)
  let limited = body.length > 8000 || claims.length > 24 || evidence.length > 9
  const refs = evidence.slice(0, 9).flatMap(({ text }, source) => {
    const parts = passages(text.slice(0, 2600), 32)
    if (text.length > 2600 || parts.length > 32) limited = true
    if (pastExpiry(text.slice(0, 2600), today)) {
      gaps.push('Source [' + (source + 1) + '] has a past expiry date. Check for updated guidance.')
      return []
    }
    return parts.slice(0, 32).map((part) => ({ ...part, source }))
  })
  const findings = claims.slice(0, 24).map((claim) => compare(claim, refs))
  const matched = findings.filter((f) => f.match && !f.warning).length
  if (needsInput) gaps.push('The draft requests human input.')
  if (!refs.length) gaps.push('No usable knowledge passages were attached to this draft.')
  if (!findings.length) gaps.push('Too little detail to compare.')
  if (limited) gaps.push('Long text was only partially checked.')
  const confidence = !matched ? 'Low' : matched < findings.length || gaps.length ? 'Partial' : 'Strong'
  return { confidence, findings, matched, gaps }
}
