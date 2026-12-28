import type { Snapshot } from '../types'
export type Sharing = { account: string; department: string }
export function sharing(state: Snapshot, department: string) {
  const scope = department || state.settings.department
  return state.team.vectors && scope && scope === state.team.department
    ? { account: state.accountId, department: scope }
    : undefined
}
export function analyze<T>(
  data: object,
  scope: Sharing | undefined,
  done: (result: T) => void,
  failed: () => void,
  status: (s: string) => void,
) {
  const worker = new Worker(new URL('../knowledge/topics.worker.ts', import.meta.url), {
    type: 'module',
  })
  let alive = true
  worker.onerror = failed
  worker.onmessage = async ({ data }) => {
    if (!alive) return
    if (data.op === 'done') {
      done(data.result)
      worker.terminate()
      return
    }
    if (!scope) return
    const { account, department } = scope
    if (data.op === 'lookup') {
      const hit = await Promise.race([
        window.inbox.vectorCache(account, department, data.key).catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(resolve, 900)),
      ])
      if (!alive) return
      status(hit?.blocks ? 'Reused team vectors' : 'Computed locally')
      worker.postMessage({ blocks: hit?.blocks, publish: hit?.publish })
    } else if (data.op === 'store') {
      try {
        await window.inbox.vectorCache(account, department, data.key, data.blocks)
        if (alive) status('Shared encrypted vectors')
      } catch {
        if (alive) status('Local vectors · sharing unavailable')
      }
    }
  }
  worker.postMessage({ ...data, share: !!scope })
  return () => {
    alive = false
    worker.terminate()
  }
}
