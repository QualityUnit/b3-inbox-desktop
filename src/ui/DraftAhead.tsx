import { draftCalls } from '../agents/search'
import './draft-ahead.css'

export function DraftAhead({
  id,
  value,
  change,
  daily,
  setDaily,
}: {
  id: string
  daily?: number
  setDaily?: (n?: number) => void
  value: number
  change: (n: number) => void
}) {
  const valid = Number.isInteger(value) && value >= 0 && value <= 100
  return (
    <div className="draft-ahead">
      <label htmlFor={id}>Replies to prepare ahead</label>
      <div role="group" aria-label="Draft queue size">
        {[0, 3, 5, 10, 25].map((n) => (
          <button type="button" key={n} aria-pressed={n === value} onClick={() => change(n)}>
            {n || 'On demand'}
          </button>
        ))}
        <input
          id={id}
          aria-describedby={id + '-hint'}
          aria-invalid={!valid}
          type="number"
          required
          min={0}
          max={100}
          step={1}
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => change(e.currentTarget.valueAsNumber)}
        />
      </div>
      <small id={id + '-hint'}>
        {!valid
          ? 'Choose a whole number from 0 to 100.'
          : value === 0
            ? 'No automatic drafts. Choose Prepare reply on a ticket to use AI.'
            : 'Up to the number of eligible synced tickets in the active account. Set 0 for on demand.'}
      </small>
      {setDaily && (value > 0 || daily !== undefined) && (
        <>
          <label htmlFor={id + '-daily'}>Daily limit for automatic AI requests</label>
          <input
            id={id + '-daily'}
            type="number"
            placeholder="Unlimited"
            min={1}
            max={10000}
            step={1}
            value={daily !== undefined && Number.isFinite(daily) ? daily : ''}
            onChange={(e) =>
              setDaily(e.currentTarget.value === '' ? undefined : e.currentTarget.valueAsNumber)
            }
          />
          {daily !== undefined && (
            <small>
              Up to {draftCalls} calls per draft including search follow-ups. Failed attempts count.
              Resets at midnight UTC. Manual requests are separate.
            </small>
          )}
        </>
      )}
    </div>
  )
}
