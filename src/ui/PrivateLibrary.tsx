import { KnowledgeMenu } from './KnowledgeMenu'
import { PrivateCoach } from './PrivateCoach'
import type { Settings } from '../types'
import React, { useEffect, useState } from 'react'
import { LockKeyhole, Plus, Trash2 } from 'lucide-react'
import { GuideShelf } from './GuideShelf'
import { GuideTree } from './GuideTree'
import { Bub } from './Bub'
import type { GuideDrafts } from './GuideEditor'
import type { ShelfRequest } from '../knowledge/shelf'
const Editor = React.lazy(() => import('./GuideEditor'))
const blank = { id: '', body: '', path: 'New private guide', version: '', edited: false, local: true }
export function PrivateLibrary({
  account,
  drafts,
  openCompany,
  provider,
}: {
  openCompany: () => void
  provider: Settings['provider']
  account: string
  drafts: GuideDrafts
}) {
  const [ai, toggle] = useState(false)
  const [data, set] = useState<Awaited<ReturnType<typeof window.inbox.guideShelf>>>()
  const [id, select] = useState<string | undefined>(drafts.keys().next().value)
  const [query, search] = useState(''),
    [error, warn] = useState(''),
    [revision, reset] = useState(0)
  async function run(r: ShelfRequest) {
    warn('')
    const result = await window.inbox.guideShelf(account, r)
    set(result)
    return result
  }
  const fail = (e: unknown) => warn(String(e))
  useEffect(() => {
    void run({ action: 'list', personal: true }).catch(fail)
  }, [])
  const rows = data?.notes ?? []
  const guide = id === '' ? blank : (rows.find((g) => g.id === id) ?? rows[0])
  const filtered = rows.filter((g) =>
    query
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .every((t) => (g.body + ' ' + data?.folders[g.id]).toLowerCase().includes(t)),
  )
  return (
    <main className="workspacePage knowledgePage">
      <header>
        <Bub pose="books" />
        <h2>Private knowledge</h2>
        <small>
          <LockKeyhole size={13} /> This device only · No team sync
        </small>
        <button
          data-ask-view
          aria-pressed={ai}
          onClick={() => {
            if (!guide) select('')
            toggle(!ai)
          }}
        >
          Ask AI
        </button>
        <button
          aria-label="New private guide"
          onClick={() => {
            search('')
            select('')
          }}
        >
          <Plus size={16} /> New guide
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      <div className={ai && guide ? 'libraryGrid withChat' : 'libraryGrid'}>
        <GuideShelf>
          <KnowledgeMenu personal switchView={openCompany} />
          <div className="guide-finder">
            <input
              type="search"
              aria-label="Search private knowledge"
              placeholder="Search private knowledge"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          <GuideTree
            personal
            docs={filtered}
            id={guide?.id}
            folders={data?.folders ?? {}}
            select={select}
            drafts={drafts}
            move={(id, folder) =>
              void run({ action: 'move', personal: true, id, folder })
                .then(() => select(id))
                .catch(fail)
            }
          />
          {drafts.has('') && <button onClick={() => select('')}>• Unsaved guide</button>}
        </GuideShelf>
        <div className="reader">
          {guide ? (
            <React.Suspense fallback="Opening…">
              <Editor
                key={guide.id + guide.version + revision}
                guide={guide}
                drafts={drafts}
                account={account}
                saved={(g) => {
                  select(g.id)
                  reset((n) => n + 1)
                }}
                personalSave={async (body) => {
                  const result = await run({
                    action: 'save',
                    id: guide.id,
                    version: guide.version,
                    body,
                  })
                  return result.notes.find((g) => g.id === guide.id) ?? result.notes[0]
                }}
              />
              {guide.id && (
                <button
                  onClick={() => {
                    if (confirm('Delete this private guide and its unsaved changes?'))
                      void run({ action: 'save', id: guide.id, version: guide.version, body: null })
                        .then(() => {
                          drafts.delete(guide.id)
                          select(undefined)
                        })
                        .catch(fail)
                  }}
                >
                  <Trash2 size={14} /> Delete private guide
                </button>
              )}
            </React.Suspense>
          ) : (
            <>
              <h3>Your private guides</h3>
              <button onClick={() => select('')}>Create your first guide</button>
            </>
          )}
        </div>
        {ai && guide && (
          <PrivateCoach
            key={JSON.stringify([guide.id, guide.version, provider])}
            account={account}
            provider={provider}
            guide={guide}
            drafts={drafts}
            apply={(body) => {
              drafts.set(guide.id, { body, version: guide.version })
              reset((n) => n + 1)
            }}
          />
        )}
      </div>
    </main>
  )
}
