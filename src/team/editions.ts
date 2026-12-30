import type { Team } from './client'

// Each edition gets a new immutable encrypted slot. Two writers starting from
// the same edition must compete for the same create-only slot.
export const slot = (name: string, edition: number) =>
  edition === 1 ? name : 'editions/' + name + '/' + edition

export async function newest(
  team: Team,
  name: string,
  company: boolean,
  after: number,
  check: () => void,
) {
  async function read(n: number) {
    check()
    const value = await team.findKnowledge(slot(name, n), company)
    check()
    return value
  }
  let low = after + 1
  let body = await read(low)
  if (!body) return ''
  let high = low + 1
  // Exponential search bounds catch-up cost for a newly opened, long-lived guide.
  while (true) {
    if (high > 2_000_000_000) throw Error('Guide history exceeds the supported range.')
    const next = await read(high)
    if (!next) break
    body = next
    const gap = high - low
    low = high
    high += gap * 2
  }
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2)
    const next = await read(mid)
    if (next) {
      low = mid
      body = next
    } else high = mid
  }
  return JSON.stringify({ edition: low, body })
}
