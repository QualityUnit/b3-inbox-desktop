import type { Snapshot } from '../types'
export function syncStatus(state: Snapshot) {
  const t = state.team
  if (!t.url) return 'Off'
  if (t.error) return 'Check sync'
  if (t.checking) return 'Syncing…'
  if (t.checkedAt)
    return (
      'Checked ' + new Date(t.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    )
  return 'Connected'
}
