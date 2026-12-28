import type { Api, Snapshot } from '../types'
import type { Sample, Outcome } from './samples'

export type Evaluation = Outcome & { revision: string; previous?: Outcome['verdict'] }
export type Suite = { scope: string; department: string; cases: Sample[]; results: Evaluation[] }
type Client = Pick<Api, 'guideRevision' | 'backtest'>
export function runScope({ accountId, settings: s, security }: Snapshot) {
  return JSON.stringify([
    accountId,
    s.mode,
    s.host,
    s.department,
    s.provider,
    s.provider === 'demo' ? undefined : s[`${s.provider}Path`],
    security?.epoch,
  ])
}

// A single, explicitly pinned sample in renderer memory. Never put ticket
// bodies, ground truth or replies in localStorage or the knowledge index.
let pinned: Suite | undefined
export function pin(s?: Suite) {
  pinned = s
}
export function remembered(scope: string, department?: string) {
  if (pinned?.scope === scope && (department === undefined || pinned.department === department))
    return pinned
}

export async function changedCases(api: Client, account: string, suite: Suite) {
  const rows = suite.results
  if (rows.length !== suite.cases.length || !rows.length || rows.length > 100)
    throw Error('Incomplete sample.')
  const changed: number[] = []
  for (let i = 0; i < rows.length; i += 8) {
    const part = suite.cases
      .slice(i, i + 8)
      .map((sample, j) => ({ ...sample, searches: rows[i + j].searches }))
    const revisions = await api.guideRevision(account, part)
    if (revisions.length !== part.length) throw Error('Incomplete knowledge check.')
    revisions.forEach((value, j) => {
      if (value !== rows[i + j].revision) changed.push(i + j)
    })
  }
  return changed
}

// Only called from a deliberate run action or a one-save opt-in. Baseline
// checks pass through local retrieval only and never call a model.
export async function runCases(
  api: Client,
  account: string,
  cases: Sample[],
  results: Evaluation[],
  indices: number[],
  stop: () => boolean,
  update: (rows: Evaluation[]) => void,
) {
  let rows = [...results]
  for (const i of indices) {
    if (stop()) break
    const [revision] = await api.guideRevision(account, [cases[i]])
    if (!revision) throw Error('Missing knowledge revision.')
    if (stop()) break
    const result = await api.backtest(account, cases[i])
    rows[i] = { ...result, revision: result.evidenceRevision ?? revision, previous: results[i]?.verdict }
    update([...rows])
  }
  return rows
}
