import { sourceNames, type Source } from './desks'

export function SourceOptions() {
  return (
    <>
      {Object.entries(sourceNames)
        .filter(([id]) => id !== 'demo')
        .map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
    </>
  )
}

export function DeskFields({
  mode,
  identifier,
  secret,
  disabled,
  onIdentifier,
  onSecret,
}: {
  mode: Source
  identifier: string
  secret: string
  disabled?: boolean
  onIdentifier: (value: string) => void
  onSecret: (value: string) => void
}) {
  const email = mode === 'jira' || mode === 'zendesk'
  return (
    <>
      {mode === 'zendesk' && (
        <p className="w-hint">
          Internal pilot only. Use Zendesk agent credentials approved for this tenant.
        </p>
      )}
      {mode === 'helpscout' && (
        <p className="w-hint">Use OAuth client credentials authorized for this mailbox.</p>
      )}
      {mode === 'intercom' && (
        <p className="w-hint">
          Use a private app token from this workspace. Review its permissions before connecting.
        </p>
      )}
      {(email || mode === 'helpscout') && (
        <label>
          {mode === 'helpscout'
            ? 'Client ID'
            : mode === 'jira'
              ? 'Atlassian account email'
              : 'Agent email'}
          <input
            type={email ? 'email' : 'text'}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            value={identifier}
            onChange={(e) => onIdentifier(e.target.value)}
          />
        </label>
      )}
      <label>
        {mode === 'intercom'
          ? 'Private app access token'
          : mode === 'helpscout'
            ? 'Client secret'
            : email
              ? 'API token'
              : 'API key'}
        <input
          type="password"
          autoComplete="new-password"
          disabled={disabled}
          value={secret}
          onChange={(e) => onSecret(e.target.value)}
        />
      </label>
    </>
  )
}
