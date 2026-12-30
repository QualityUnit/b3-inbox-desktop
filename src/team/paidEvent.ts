// The server sees a feature flag, never the participant list or meeting time.
export function paidEvent(m: { signal?: string; meeting?: unknown }) {
  if (m.meeting !== undefined) return true
  if (!m.signal) return false
  try {
    const s = JSON.parse(m.signal)
    return s?.group === true || (Array.isArray(s?.members) && s.members.length > 2)
  } catch {
    return false
  }
}
