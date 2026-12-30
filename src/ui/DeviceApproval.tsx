import { useEffect, useState } from 'react'

export function DeviceApproval({
  account,
  department,
  owner,
  refresh,
}: {
  account: string
  department: string
  owner: boolean
  refresh: () => Promise<void>
}) {
  const [status, set] = useState<Awaited<ReturnType<typeof window.inbox.deviceApproval>>>({
    state: 'loading',
  })
  const [attempt, start] = useState(0)
  useEffect(() => {
    let alive = true,
      timer: ReturnType<typeof setTimeout>
    async function check(request: boolean) {
      try {
        const result = await window.inbox.deviceApproval(account, department, request)
        if (!alive) return
        set(result)
        if (result.state === 'ready') {
          await refresh()
          return
        }
        if (result.state !== 'idle') timer = setTimeout(() => void check(false), 5000)
      } catch {
        if (alive) set({ state: 'failed' })
      }
    }
    void check(attempt > 0)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [account, department, attempt])
  const pending = status.state === 'pending'
  return (
    <div className="shareSync" role="status">
      {status.state === 'loading' ? (
        <strong>Checking this computer…</strong>
      ) : status.state === 'ready' ? (
        <strong>Computer approved</strong>
      ) : status.state === 'waiting' ? (
        <>
          <strong>Approved · Waiting for keys</strong>
          <span>Open the first approved owner computer in this organization to finish.</span>
        </>
      ) : pending ? (
        <>
          <strong>Waiting for approval · {status.code}</strong>
          <span>
            {owner
              ? 'Match this code in Dashboard → Devices.'
              : 'Ask the owner to match this code in Dashboard → Devices.'}{' '}
            Expires at {new Date(status.until!).toLocaleTimeString()}.
          </span>
          {owner && (
            <button className="primary" onClick={() => void window.inbox.deviceDashboard()}>
              Open dashboard
            </button>
          )}
        </>
      ) : (
        <>
          <strong>
            {status.state === 'failed' ? 'Couldn’t check access' : 'Approve this computer'}
          </strong>
          <span>
            {status.state === 'failed'
              ? 'Check your connection and department access.'
              : 'The organization owner confirms this device. You choose what to share next.'}
          </span>
          <button
            className="primary"
            onClick={() => {
              set({ state: 'loading' })
              start((n) => n + 1)
            }}
          >
            {status.state === 'failed' ? 'Try again' : 'Request approval'}
          </button>
        </>
      )}
    </div>
  )
}
