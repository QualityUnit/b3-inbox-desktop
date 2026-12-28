import { setTimeout as wait } from 'node:timers/promises'

// In particular, never replay a claim or finalization with an unknown outcome.
export async function draftRequest(
  read: boolean,
  attempt: () => Promise<Response>,
  pause = () => wait(300 + Math.floor(Math.random() * 250)),
) {
  if (!read) return attempt()
  let response: Response
  try {
    response = await attempt()
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    await pause()
    return attempt()
  }
  if (![502, 503, 504].includes(response.status) || response.headers.has('retry-after')) return response
  await response.body?.cancel().catch(() => {})
  await pause()
  return attempt()
}
