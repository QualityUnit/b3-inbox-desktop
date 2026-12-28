import { useEffect, useState } from 'react'
import { CloudDownload } from 'lucide-react'
import type { Api } from '../types'
import type { DocumentSource } from '../connectors/documents'

export function CloudDocuments({ account, refresh }: { account: string; refresh: () => unknown }) {
  const [provider, select] = useState<DocumentSource['provider']>('google')
  const [link, setLink] = useState('')
  const [client, setClient] = useState('')
  const [preview, setPreview] = useState<Awaited<ReturnType<Api['previewDocument']>>>()
  const [busy, wait] = useState(false)
  const [notice, report] = useState('')
  const [error, warn] = useState('')
  useEffect(() => {
    if (!preview) return
    return () => {
      void window.inbox.discardDocument(preview.key).catch(() => {})
    }
  }, [preview])
  async function load() {
    wait(true)
    warn('')
    report('')
    try {
      if (!preview) {
        setPreview(
          await window.inbox.previewDocument(account, {
            provider,
            url: link,
            client: provider === 'sharepoint' ? client : undefined,
          }),
        )
      } else {
        const path = await window.inbox.importDocument(account, preview.key)
        setLink('')
        setPreview(undefined)
        report('Indexed ' + path)
        await refresh()
      }
    } catch (e) {
      warn(e instanceof Error ? e.message.replace(/^.*?Error: /, '') : 'Could not import document.')
    } finally {
      wait(false)
    }
  }
  return (
    <details>
      <summary>
        <CloudDownload size={15} /> Import from Google Drive or SharePoint
      </summary>
      <p>
        Save a reviewed copy in this account. Matching excerpts may go to your AI provider. Reimport to
        refresh it.
      </p>
      {preview ? (
        <>
          <label>
            Review the extracted text
            <textarea readOnly rows={8} value={preview.body} />
          </label>
          {preview.update && <p>This replaces the previously imported copy.</p>}
        </>
      ) : (
        <>
          <div className="line">
            {(['google', 'sharepoint'] as const).map((p) => (
              <button
                type="button"
                disabled={busy}
                key={p}
                aria-pressed={p === provider}
                className={p === provider ? 'primary' : ''}
                onClick={() => {
                  select(p)
                  setLink('')
                  warn('')
                  report('')
                }}
              >
                {p === 'google' ? 'Google Drive' : 'SharePoint'}
              </button>
            ))}
          </div>
          <label>
            {provider === 'google' ? 'Google Docs or Drive file link' : 'Direct SharePoint file URL'}
            <input
              type="url"
              disabled={busy}
              autoComplete="off"
              placeholder={
                provider === 'google'
                  ? 'https://docs.google.com/document/d/…'
                  : 'https://company.sharepoint.com/sites/Team/Shared Documents/Guide.docx'
              }
              maxLength={4096}
              value={link}
              onChange={(e) => {
                setLink(e.target.value)
                warn('')
                report('')
              }}
            />
          </label>
          {provider === 'sharepoint' && (
            <label>
              Microsoft application ID
              <input
                disabled={busy}
                value={client}
                maxLength={64}
                placeholder="Leave blank to use the configured app"
                onChange={(e) => setClient(e.target.value)}
              />
            </label>
          )}
          <p>
            {provider === 'google' ? 'Google Docs, ' : ''}DOCX, Markdown or text · 1 MB of extracted text
          </p>
          <p>
            Sign-in requests read access to{' '}
            {provider === 'google' ? 'your Drive' : 'sites you can access'}. Only the selected document
            is imported.
          </p>
        </>
      )}
      <div className="line">
        <button
          type="button"
          disabled={busy || !link.trim()}
          className="primary"
          onClick={() => void load()}
        >
          {busy
            ? preview
              ? 'Indexing…'
              : 'Waiting for sign-in and file…'
            : preview
              ? preview.update
                ? 'Update local copy'
                : 'Add to knowledge'
              : 'Sign in and preview'}
        </button>
        {preview && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setPreview(undefined)
              warn('')
            }}
          >
            Discard preview
          </button>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  )
}
