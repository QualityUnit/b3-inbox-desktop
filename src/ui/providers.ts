import type { Snapshot } from '../types'
import { agents, agentName, binaries, type Agent } from '../agents/catalog'
export { agents as providers, agentName, binaries, type Agent as Provider }
export const detected = (state: Snapshot, provider: Agent) =>
  state.agents.find((a) => a.name === binaries[provider])?.path
export function agentPaths(state: Snapshot, saved?: Partial<Record<`${Agent}Path`, string>>) {
  return Object.fromEntries(
    agents.map((id) => [id, saved?.[`${id}Path`] || detected(state, id) || binaries[id]]),
  ) as Record<Agent, string>
}
