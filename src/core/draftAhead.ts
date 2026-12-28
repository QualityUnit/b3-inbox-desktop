import type { Item, Settings } from '../types'

/** One account's outstanding work. Shared replies count, completed tickets do not.
 * Failed attempts reserve a slot so one provider failure cannot drain the entire queue.
 */
export function draftAhead(
  settings: Pick<Settings, 'target' | 'autoDraft'>,
  items: Iterable<Pick<Item, 'status'>>,
) {
  const target =
    settings.autoDraft !== false &&
    Number.isInteger(settings.target) &&
    settings.target >= 0 &&
    settings.target <= 100
      ? settings.target
      : 0
  let prepared = 0,
    inFlight = 0,
    failed = 0,
    queued = 0
  for (const t of items) {
    switch (t.status) {
      case 'ready':
      case 'review':
        prepared++
        break
      case 'preparing':
        inFlight++
        break
      case 'failed':
        failed++
        break
      case 'queued':
        queued++
        break
    }
  }
  const slots = Math.min(queued, Math.max(0, target - prepared - inFlight - failed))
  return { target, prepared, inFlight, failed, slots }
}

// Keep the normal browsing window when drafting is paused. Only enlarge it
// when the operator explicitly wants a larger standing queue.
export function candidateLimit(settings: Pick<Settings, 'target' | 'autoDraft'>) {
  return Math.max(25, draftAhead(settings, []).target)
}
