import { useEffect, useState } from 'react'
export function RepoLogin({ value, change }: { value: string; change: (v: string) => void }) {
  const [client, setClient] = useState('')
  const [pending, setPending] = useState<{ code: string; id: string }>()
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(false)
  useEffect(() => {
    if (!pending) return
    let active = true
    const timer = setInterval(async () => {
      try {
        if ((await window.inbox.repoPoll(pending.id)) && active) {
          change(pending.id)
          setPending(undefined)
        }
      } catch {
        if (active) {
          setPending(undefined)
          setError('GitHub sign-in expired or was declined. Try again.')
        }
      }
    }, 2500)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [pending])
  return (
    <div className="protection">
      <strong>GitHub App sign-in</strong>
      {value.startsWith('device:') ? (
        <p>Authorized for this setup. Sign in again when access expires.</p>
      ) : pending ? (
        <p role="status">
          Enter <b>{pending.code}</b> on github.com/login/device. Waiting for approval…
        </p>
      ) : (
        <>
          <label>
            GitHub App client ID
            <input
              value={client}
              onChange={(e) => setClient(e.target.value)}
              placeholder="From your administrator"
            />
          </label>
          <button
            type="button"
            disabled={!client.trim() || waiting}
            onClick={async () => {
              setWaiting(true)
              setError('')
              try {
                change('')
                setPending(await window.inbox.repoStart(client.trim()))
              } catch {
                setError('Check that device sign-in is enabled for your GitHub App.')
              } finally {
                setWaiting(false)
              }
            }}
          >
            Sign in with GitHub
          </button>
          <label>
            Or use a fine-grained repository token
            <input
              type="password"
              autoComplete="off"
              required
              minLength={20}
              value={value}
              onChange={(e) => change(e.target.value)}
            />
          </label>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
