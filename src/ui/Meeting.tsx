import { useState } from 'react'
import { CalendarClock } from 'lucide-react'
import type { ChatMessage } from '../team/chatTypes'

export type Meeting = NonNullable<ChatMessage['meeting']>
export function Schedule({
  guests,
  retention,
  post,
  cancel,
}: {
  guests: string[]
  retention: number
  post: (meeting: Meeting) => Promise<void>
  cancel: () => void
}) {
  const [video, withVideo] = useState(true)
  const [when, setWhen] = useState(() => {
    const d = new Date(Math.ceil((Date.now() + 900000) / 900000) * 900000)
    return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  })
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  return (
    <form
      className="meetingForm"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy || !guests.length) return
        const at = Date.parse(when)
        if (!Number.isFinite(at) || at < Date.now() + 60000 || at >= Date.now() + retention * 86400000) {
          warn(
            'Choose a time at least a minute ahead and within the chat retention period (' +
              retention +
              ' days).',
          )
          return
        }
        wait(true)
        warn('')
        try {
          await post({ at, guests, video })
          cancel()
        } catch {
          warn('Could not confirm the meeting. Check the conversation before retrying.')
        } finally {
          wait(false)
        }
      }}
    >
      <label>
        Starts · {Intl.DateTimeFormat().resolvedOptions().timeZone}
        <input
          type="datetime-local"
          value={when}
          required
          disabled={busy}
          onChange={(e) => setWhen(e.target.value)}
        />
      </label>
      <div role="group" aria-label="Meeting type">
        {['Voice', 'Video'].map((type, i) => (
          <button
            type="button"
            disabled={busy}
            key={type}
            aria-pressed={video === !!i}
            onClick={() => withVideo(!!i)}
          >
            {type}
          </button>
        ))}
      </div>
      <small>Everyone in this conversation will see the time and guest list. You start the call.</small>
      {error && <span role="alert">{error}</span>}
      <button type="submit" disabled={busy || !guests.length}>
        <CalendarClock />
        {busy ? 'Scheduling…' : 'Post meeting'}
      </button>
      <button type="button" disabled={busy} onClick={cancel}>
        Cancel
      </button>
    </form>
  )
}
