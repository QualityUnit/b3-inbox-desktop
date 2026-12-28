import type { Draft, Evidence, KnowledgeQuery } from '../types'
import type { SearchMode } from '../knowledge/search'

export const maxLookups = 2
export const draftCalls = maxLookups + 1

// Use the CLIs' existing structured output channel. Search requests never become
// user-visible drafts or arrive at the helpdesk, even on a failed search.
export async function researchDraft(
  turn: (references: Evidence[], steps: KnowledgeQuery[]) => Promise<Draft>,
  search: (query: string, mode: SearchMode) => Promise<Evidence[]>,
) {
  const evidence: Evidence[] = []
  const searches: KnowledgeQuery[] = []
  for (;;) {
    const result = await turn([...evidence], [...searches])
    const action = result.group.trim().toLowerCase()
    if (!action.startsWith('kb.')) return { draft: result, evidence, searches }
    const mode =
      action === 'kb.search'
        ? 'hybrid'
        : action === 'kb.vector'
          ? 'vector'
          : action === 'kb.syntax'
            ? 'syntax'
            : undefined
    const query = result.body.trim()
    if (!mode || !query || query.length > 256 || /[\x00-\x1f]/.test(query))
      throw Error('The agent returned an invalid knowledge search. Retry or review manually.')
    if (searches.length >= maxLookups || searches.some((x) => x.query === query && x.mode === mode))
      throw Error('The agent repeated a search or exceeded the search limit. Review manually.')
    const hits = await search(query, mode)
    const added = appendPassages(evidence, hits)
    searches.push({ query, mode, added })
  }
}

export function appendPassages(evidence: Evidence[], hits: Evidence[]) {
  const start = evidence.length
  for (const hit of hits) {
    if (evidence.some((e) => e.text === hit.text)) continue
    evidence.push({
      ...hit,
      title: hit.title === hit.path ? 'Knowledge document' : hit.title.slice(0, 200),
      text: hit.text.slice(0, 2000),
    })
    if (evidence.length - start === 3) break
  }
  return evidence.length - start
}
