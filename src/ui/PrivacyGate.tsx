import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { LoaderCircle, LockKeyhole } from 'lucide-react'
import { Bub } from './Bub'
import google from './assets/google-signin.svg'
import './privacy.css'

type Privacy = { managed: boolean; lock: () => void }
const Context = createContext<Privacy | null>(null)
export function usePrivacy() {
  const value = useContext(Context)
  if (!value) throw Error('Privacy check missing')
  return value
}

type Stage = 'checking' | 'open' | 'locked' | 'locking' | 'checkError' | 'lockError'

// Never mount App, its poller, project setup or any dialogs until the main process
// has confirmed access. A locked profile starts in a fresh renderer.
export function PrivacyGate({ children }: { children: ReactNode }) {
  const [stage, show] = useState<Stage>('checking')
  const [managed, setManaged] = useState(false)
  async function check() {
    show('checking')
    try {
      const status = await window.inbox.privacy()
      if (typeof status?.locked !== 'boolean' || typeof status.managed !== 'boolean')
        throw Error('Missing privacy status')
      setManaged(status.managed)
      show(status.locked ? 'locked' : 'open')
    } catch {
      show('checkError')
    }
  }
  useEffect(() => {
    void check()
  }, [])

  async function lock() {
    // Drop rendered customer data immediately, even if the native lock operation fails.
    flushSync(() => show('locking'))
    try {
      await window.inbox.lock()
      show('locked')
    } catch {
      show('lockError')
    }
  }
  if (stage === 'open') return <Context.Provider value={{ managed, lock }}>{children}</Context.Provider>

  return (
    <main className="privacyGate" aria-label="Desktop access">
      {stage !== 'checking' && (
        <section>
          <Bub pose="lock" />
          <div className="privacyBrand">
            <LockKeyhole />
            b3.inbox
          </div>
          {stage === 'locked' ? (
            <Unlock unlocked={() => show('open')} relock={lock} />
          ) : stage === 'locking' ? (
            <p role="status">Locking…</p>
          ) : (
            <>
              <h1>Access unavailable</h1>
              <p role="alert">
                {stage === 'lockError'
                  ? 'Couldn’t finish locking. Try again or quit b3.inbox.'
                  : 'Couldn’t verify access to this computer.'}
              </p>
              <button onClick={stage === 'lockError' ? lock : check}>Try again</button>
            </>
          )}
        </section>
      )}
    </main>
  )
}

function Unlock({ unlocked, relock }: { unlocked: () => void; relock: () => void }) {
  const [waiting, wait] = useState(false)
  const [code, display] = useState('')
  const [error, warn] = useState(false)
  const attempt = useRef(0)
  useEffect(() => {
    if (!waiting) return
    const n = attempt.current
    const read = () =>
      void window.inbox
        .organization()
        .then(({ pendingCode }) => {
          if (n === attempt.current && pendingCode && /^[A-Za-z0-9_-]{6}$/.test(pendingCode))
            display(pendingCode)
        })
        .catch(() => {})
    read()
    const timer = setInterval(read, 500)
    return () => clearInterval(timer)
  }, [waiting])
  async function signIn() {
    const n = ++attempt.current
    display('')
    warn(false)
    wait(true)
    try {
      await window.inbox.organization({ type: 'signIn' })
      // Sign-in alone never grants access. The main process must authorize
      // this profile before we mount a fresh inbox in this renderer.
      if (n !== attempt.current) return
      const status = await window.inbox.privacy()
      if (status.locked !== false || status.managed !== true) throw Error('Still locked')
      if (n === attempt.current) unlocked()
    } catch {
      if (n !== attempt.current) return
      attempt.current++
      wait(false)
      warn(true)
    }
  }
  function cancel() {
    attempt.current++
    // A login can complete while the cancel event is in transit. Locking
    // aborts pending requests and also revokes a session that just finished.
    relock()
  }
  return waiting ? (
    <>
      <h1>Continue in your browser</h1>
      <p>Approve only if this code matches.</p>
      <div role="status">{code ? <code>{code}</code> : <LoaderCircle className="spin" />}</div>
      <button onClick={cancel}>Cancel sign-in</button>
    </>
  ) : (
    <>
      <h1>Desktop locked</h1>
      <p>Use the Google account linked to this desktop.</p>
      {error && <p role="alert">Couldn’t unlock. Check your account and connection, then try again.</p>}
      <button onClick={signIn} autoFocus>
        <img width={19} height={19} src={google} alt="" />
        Sign in with Google
      </button>
    </>
  )
}
