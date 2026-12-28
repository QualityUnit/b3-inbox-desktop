import type { ActionName } from '../core/ticketActions'

// Preserve the provider's default order for actions used equally often.
export function ranked(usage: Record<string, number> = {}, actions: ActionName[]) {
  return [...actions].sort((a, b) => (usage[b] ?? 0) - (usage[a] ?? 0))
}
