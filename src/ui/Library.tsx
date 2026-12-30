import { KnowledgeMenu } from './KnowledgeMenu'
import { GuideTree } from './GuideTree'
import { GuideShelf } from './GuideShelf'
import { Voice, FileInput } from './PromptTools'
import type { GuideDrafts } from './GuideEditor'
import type { useKnowledgeChat } from './useKnowledgeChat'
import React, { useEffect, useRef, useState } from 'react'
import { Settings, ArrowUp, PanelRight, X, Plus, LoaderCircle } from 'lucide-react'
import { GuideFinder, type Selection } from './GuideFinder'
import { Bub } from './Bub'
import { agentName } from './providers'
import type { Guide, Snapshot } from '../types'
import type { LibraryReply } from '../agents/library'
import './library.css'
const api = window.inbox
type Doc = Awaited<ReturnType<typeof api.guides>>[number]

const errorText = (e: unknown) => String(e).split('Error: ').pop() || 'Please try again.'
const interval = (m: number) =>
  m === 1440
    ? 'day'
    : m === 60
      ? 'hour'
      : m % 1440 === 0
        ? m / 1440 + ' days'
        : m % 60 === 0
          ? m / 60 + ' hours'
          : m + ' minutes'
const GuideEditor = React.lazy(() => import('./GuideEditor'))
const AnswerMarkdown = React.lazy(() => import('./AnswerMarkdown'))
function Thinking({ start, provider }: { start: number; provider: string }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div className="thinking" role="status">
      <LoaderCircle className="spin" size={15} />
      {provider} is working · {Math.max(0, Math.floor((now - start) / 1000))}s
    </div>
  )
}
export function Library({
  initialSources,
  sourcesOpened,
  openPrivate,
  state,
  query,
  edit,
  refresh,
  editing,
  children,
  drafts,
  discussion,
}: {
  initialSources: boolean
  sourcesOpened: () => void
  openPrivate: () => void
  state: Snapshot
  query: string
  edit: (selection?: Selection) => void
  refresh: () => Promise<unknown>
  editing: boolean
  children: React.ReactNode
  drafts: GuideDrafts
  discussion: ReturnType<typeof useKnowledgeChat>
}) {
  const account = state.accountId
  const [docs, list] = useState<Doc[]>([])
  const [selected, select] = useState(() => drafts.keys().next().value || '')
  const [guide, read] = useState<Guide>()
  const [tab, view] = useState<'library' | 'sources'>(initialSources ? 'sources' : 'library')
  useEffect(() => {
    if (initialSources) sourcesOpened()
  }, [initialSources])
  const [chat, toggle] = useState(true)
  const [attached, attach] = useState(false)
  const { question, turns, request, change, file } = discussion
  const type = (question: string) => change({ question })
  const asking = !!request && !request.error
  const [editorKey, resetEditor] = useState(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const openSource = React.useCallback(
    (id: string) => {
      if (!docs.some((d) => d.id === id)) {
        warn('This source is no longer available. Refresh knowledge and ask again.')
        return
      }
      select(id)
      document.querySelector('.reader')?.scrollTo(0, 0)
    },
    [docs],
  )

  const [pending, wait] = useState('')
  const [error, warn] = useState('')
  const [status, notify] = useState('')
  const [revision, reload] = useState(0)
  const [sites, sources] = useState<Awaited<ReturnType<typeof api.website>>['sites']>([])
  const [preview, review] = useState<Awaited<ReturnType<typeof api.website>>['preview']>()
  const [minutes, setMinutes] = useState(0)
  const [url, setUrl] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const provider = agentName[state.settings.provider]
  const schedule = state.schedules.find((x) => x.task === 'index')
  useEffect(() => {
    if (editing) return
    let valid = true
    api
      .guides(account)
      .then((rows) => {
        if (valid) list(rows)
      })
      .catch((e) => warn(errorText(e)))
    api
      .website(account, { action: 'list' })
      .then((r) => {
        if (valid) sources(r.sites)
      })
      .catch((e) => warn(errorText(e)))
    return () => {
      valid = false
    }
  }, [account, editing, revision, state.indexed, tab])
  const id = docs.some((d) => d.id === selected)
    ? selected
    : (docs.find((d) => d.path.startsWith('knowledge/')) ?? docs[0])?.id
  useEffect(() => {
    let valid = true
    read(undefined)
    attach(false)
    if (id)
      api
        .guide(account, id)
        .then((d) => {
          if (valid) read(d)
        })
        .catch((e) => warn(errorText(e)))
    return () => {
      valid = false
    }
  }, [account, id, docs])
  useEffect(() => {
    const pane = log.current
    if (!pane) return
    if (request) pane.scrollTop = pane.scrollHeight
    else if (turns.length) {
      const target = pane.querySelectorAll('.libraryTurn .answerStart')
      const last = target[target.length - 1]
      if (last) pane.scrollTop += last.getBoundingClientRect().top - pane.getBoundingClientRect().top
    }
  }, [turns, request, chat, tab])
  const [rights, grant] = useState<Awaited<ReturnType<typeof api.guideShelf>>>()
  const modal = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (tab === 'sources') modal.current?.showModal()
  }, [tab])
  useEffect(() => {
    let active = true
    grant(undefined)
    api
      .guideShelf(account, { action: 'list', personal: false })
      .then((r) => {
        if (active) grant(r)
      })
      .catch((e) => warn(errorText(e)))
    return () => {
      active = false
    }
  }, [account, state.security?.epoch, state.security?.locked])

  async function run(title: string, fn: () => Promise<void>) {
    if (pending) return
    warn('')
    notify('')
    wait(title)
    try {
      await fn()
    } catch (e) {
      warn(errorText(e))
    } finally {
      wait('')
    }
  }
  function ask() {
    if (pending || asking || !question.trim()) return
    if (attached && guide && drafts.has(guide.id)) {
      warn('Save your current changes before attaching this guide.')
      return
    }
    warn('')
    notify('')
    void discussion.send(question, attached ? guide?.id : undefined, file)
  }
  function done(message: string, reply?: LibraryReply) {
    if (reply)
      change({
        turns: turns.map((t) =>
          t.reply === reply ? { ...t, reply: { answer: message, sources: reply.sources } } : t,
        ),
      })
    notify(message)
    reload((n) => n + 1)
    void refresh().catch((e) => warn(errorText(e)))
  }
  const fetchSite = (address: string, m: number) =>
    run('Reading public pages…', async () => {
      review(undefined)
      const r = await api.website(account, { action: 'preview', url: address })
      review(r.preview)
      setMinutes(m)
      setUrl(address)
      view('sources')
    })
  return (
    <main className="workspacePage knowledgePage">
      <header>
        <Bub pose="books" />
        <h2>Knowledge</h2>
        <small title="Editing applies to this account’s index. Publishing requires separate permission.">
          {rights?.canEdit
            ? 'Can edit'
            : rights
              ? 'Read only · Use Private knowledge for notes'
              : 'Checking access…'}
        </small>
        <button
          aria-label="Knowledge settings"
          title="Knowledge sources and indexing"
          onClick={() => view('sources')}
        >
          <Settings size={16} />
        </button>
        <button
          data-ask-view
          aria-label="Ask AI about knowledge"
          aria-pressed={chat && tab === 'library'}
          onClick={() => {
            toggle(true)
            requestAnimationFrame(() => input.current?.focus())
            view('library')
          }}
        >
          <PanelRight size={16} /> Ask AI{asking ? ' …' : ''}
        </button>
        <button
          disabled={!rights?.canEdit}
          title="New guide"
          aria-label="New guide"
          onClick={() => edit()}
        >
          <Plus size={16} />
        </button>
      </header>
      {(pending || error || status) && (
        <div className={'libraryNotice ' + (error ? 'error' : '')} role="status">
          {pending || error || status}
        </div>
      )}

      <div className={'libraryGrid ' + (chat ? 'withChat' : '')}>
        <GuideShelf>
          <KnowledgeMenu switchView={openPrivate} />
          <GuideFinder
            account={account}
            initial={{ query }}
            selected={id}
            open={(hit) => select(hit.id)}
          />
          <GuideTree
            docs={docs}
            folders={rights?.folders ?? {}}
            id={id}
            drafts={drafts}
            select={select}
            move={
              rights?.canEdit
                ? (id, folder) => {
                    void api
                      .guideShelf(account, { action: 'move', personal: false, id, folder })
                      .then((r) => {
                        grant(r)
                        select(id)
                      })
                      .catch((e) => warn(errorText(e)))
                  }
                : undefined
            }
          />
        </GuideShelf>
        <div className="reader" key={guide?.id}>
          {guide ? (
            <React.Suspense fallback={<p>Opening guide…</p>}>
              <GuideEditor provider={state.settings.provider}
                key={guide.id + guide.version + editorKey + String(rights?.canEdit)}
                readOnly={!rights?.canEdit}
                guide={guide}
                drafts={drafts}
                account={account}
                saved={(d) => {
                  read((current) => (current?.id === d.id ? d : current))
                  resetEditor((x) => x + 1)
                  void refresh().catch((e) => warn(errorText(e)))
                }}
                advanced={() => edit({ id: guide.id, query: '' })}
              />
            </React.Suspense>
          ) : (
            !docs.length && (
              <>
                <h3>Start your library</h3>
                <button onClick={() => view('sources')}>Add sources</button>
              </>
            )
          )}
        </div>
        {chat && (
          <div className="libraryChat">
            <div className="line">
              <Bub pose="search" />
              <b>{provider}</b>
              <button
                disabled={!!pending || asking}
                onClick={() => {
                  change({ turns: [], request: undefined, question: '', file: undefined })
                  notify('')
                  warn('')
                  attach(false)
                }}
              >
                New chat
              </button>
              <button aria-label="Hide knowledge chat" onClick={() => toggle(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="scroll" role="log" aria-label="Knowledge conversation" ref={log}>
              {!turns.length && !request && (
                <>
                  <h3>Ask about your company</h3>
                  {[
                    'What do our guides say about refunds?',
                    'Update this guide to clarify…',
                    'Index https://example.com/docs/ weekly',
                    'Refresh our local guides every day',
                  ].map((q, i) => (
                    <button
                      className="example"
                      key={q}
                      onClick={() => {
                        type(q)
                        attach(i === 1 && !!guide)
                      }}
                    >
                      {q}
                    </button>
                  ))}
                </>
              )}
              {turns.map(({ question, reply }, i) => {
                const p = reply.proposal,
                  w = reply.website,
                  m = reply.schedule
                return (
                  <div key={i} className="libraryTurn">
                    <p>{question}</p>
                    <div className="answerStart">
                      <b>{provider}</b>
                    </div>
                    <React.Suspense fallback={<div>{reply.answer}</div>}>
                      <AnswerMarkdown
                        docs={docs}
                        text={reply.answer}
                        sources={reply.sources}
                        open={openSource}
                      />
                    </React.Suspense>
                    {reply.sources.map((s, j) => (
                      <div className="citation" key={j}>
                        {s.id ? (
                          <button
                            className="sourceJump"
                            title={s.path}
                            onClick={() => openSource(s.id!)}
                          >
                            [{j + 1}] {s.title}
                          </button>
                        ) : (
                          <b>
                            [{j + 1}] {s.title}
                          </b>
                        )}
                        <details>
                          <summary>Excerpt</summary>
                          <small>{s.path}</small>
                          <p>{s.excerpt}</p>
                        </details>
                      </div>
                    ))}
                    {p && (
                      <>
                        <strong>{p.path}</strong>
                        {p.original && (
                          <details>
                            <summary>Original</summary>
                            {p.original}
                          </details>
                        )}
                        <div className="proposal">
                          <React.Suspense fallback={p.body}>
                            <AnswerMarkdown
                              docs={docs}
                              text={p.body}
                              sources={reply.sources}
                              open={openSource}
                            />
                          </React.Suspense>
                        </div>
                        <button
                          className="primary"
                          disabled={!rights?.canEdit || !!pending || asking}
                          onClick={() =>
                            run('Saving…', async () => {
                              if (drafts.has(p.id))
                                throw Error(
                                  'Save or discard the current edits before applying a proposal.',
                                )
                              const d = await api.saveGuide(account, p.id, p.version, p.body)
                              if (d) select(d.id)
                              done('Saved to local knowledge', reply)
                            })
                          }
                        >
                          Save local guide
                        </button>
                      </>
                    )}
                    {w && (
                      <>
                        <p>
                          {w.url} · {w.minutes ? 'Every ' + interval(w.minutes) : 'Once'} · up to 50
                          public pages
                        </p>
                        <button disabled={!!pending} onClick={() => fetchSite(w.url, w.minutes)}>
                          Preview website
                        </button>
                      </>
                    )}
                    {m !== undefined && (
                      <button
                        disabled={!!pending}
                        onClick={() =>
                          run('Scheduling…', async () => {
                            await api.schedule(account, 'index', m)
                            done(
                              m
                                ? 'Scheduled local reindex every ' + interval(m)
                                : 'Local reindex disabled',
                              reply,
                            )
                          })
                        }
                      >
                        {m
                          ? 'Reindex configured guides and archive every ' + interval(m)
                          : 'Disable scheduled reindex'}
                      </button>
                    )}
                  </div>
                )
              })}
              {request && (
                <div className="libraryTurn">
                  <p>{request.text}</p>
                  {request.error ? (
                    <div role="alert" className="error">
                      {request.error}
                      <button
                        onClick={() =>
                          void discussion.send(request.text, request.selected, request.file)
                        }
                      >
                        Retry question
                      </button>
                    </div>
                  ) : (
                    <Thinking provider={provider} start={request.start} />
                  )}
                </div>
              )}
            </div>
            <div className="askBox">
              {guide && (
                <label title={guide.path}>
                  <input type="checkbox" checked={attached} onChange={(e) => attach(e.target.checked)} />{' '}
                  Attach current guide
                </label>
              )}
              <textarea
                rows={2}
                data-voice="knowledge question"
                ref={input}
                aria-label="Ask about knowledge"
                placeholder={'Ask ' + provider + '…'}
                maxLength={2000}
                value={question}
                disabled={!!pending || asking}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (question.trim()) void ask()
                  }
                }}
              />
              <button
                className="primary"
                aria-label="Ask knowledge assistant"
                disabled={!!pending || asking || !question.trim()}
                onClick={ask}
              >
                <ArrowUp size={16} />
              </button>
              <Voice field="knowledge question" disabled={!!pending || asking} />
              <FileInput
                value={file}
                change={(file) => change({ file })}
                disabled={!!pending || asking}
              />
            </div>
          </div>
        )}
      </div>
      {tab === 'sources' && (
        <dialog
          className="sourceSettings"
          aria-label="Knowledge settings"
          ref={modal}
          onCancel={() => view('library')}
        >
          <header>
            <h2>Knowledge settings</h2>
            <button aria-label="Close knowledge settings" onClick={() => view('library')}>
              <X size={16} />
            </button>
          </header>
          {(pending || error || status) && (
            <div className="libraryNotice" role="status">
              {pending || error || status}
            </div>
          )}
          <div className="scroll prefs">
            <h4>Public website section</h4>
            <div className="line">
              <input
                type="url"
                aria-label="Website section"
                placeholder="https://example.com/docs/"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value)
                  review(undefined)
                }}
              />
              <button disabled={!!pending || !url} onClick={() => fetchSite(url, 0)}>
                Preview website
              </button>
            </div>
            <p>
              Up to 50 linked HTML pages on this host and path. Only index websites you have permission
              to use.
            </p>
            {preview && (
              <div className="sitePreview">
                <b>
                  {preview.url} · {preview.pages.length} pages · {preview.skipped} skipped{' '}
                  {preview.limited && '· partial import'}
                </b>
                <details>
                  <summary>Review extracted text</summary>
                  <pre>{preview.body}</pre>
                </details>
                <label>
                  Refresh interval in minutes · 0 for one import, minimum 60 for sync
                  <input
                    aria-label="Refresh minutes"
                    type="number"
                    min={0}
                    max={43200}
                    value={minutes}
                    onChange={(e) => setMinutes(Number(e.target.value))}
                  />
                </label>
                <button
                  className="primary"
                  disabled={!rights?.canEdit || !!pending}
                  onClick={() =>
                    run('Indexing…', async () => {
                      const r = await api.website(account, {
                        action: 'save',
                        token: preview.token,
                        minutes,
                      })
                      sources(r.sites)
                      review(undefined)
                      done('Website indexed locally')
                    })
                  }
                >
                  {minutes ? 'Index and sync every ' + interval(minutes) : 'Index once'}
                </button>
                <button onClick={() => review(undefined)}>Discard</button>
              </div>
            )}
            {sites.map((site) => (
              <div key={site.url} className="sitePreview">
                <b>{site.url}</b>
                <p>
                  {site.status} ·{' '}
                  {site.minutes
                    ? 'Next sync ' + new Date(site.next).toLocaleString()
                    : 'One-time import'}
                </p>
                <button disabled={!!pending} onClick={() => fetchSite(site.url, site.minutes)}>
                  Refresh preview
                </button>
                <button
                  disabled={!rights?.canEdit || !!pending}
                  onClick={() =>
                    run('Removing source…', async () => {
                      const r = await api.website(account, { action: 'stop', url: site.url })
                      sources(r.sites)
                      done('Source disconnected. Local guide kept.')
                    })
                  }
                >
                  Disconnect and keep guide
                </button>
              </div>
            ))}
            <h4>Scheduled indexing</h4>
            <p>
              Runs while this account is active in the desktop app.{' '}
              {schedule?.minutes
                ? 'Local reindex every ' +
                  interval(schedule.minutes) +
                  ' · ' +
                  (schedule.status || 'Scheduled')
                : 'Local reindex off'}
            </p>
            {!!schedule?.minutes && (
              <button
                onClick={() =>
                  run('Stopping…', async () => {
                    await api.schedule(account, 'index', 0)
                    done('Local reindex disabled')
                  })
                }
              >
                Stop scheduled reindex
              </button>
            )}
            {children}
          </div>
        </dialog>
      )}
    </main>
  )
}
