import { MergeReview } from './MergeReview'
import { GuideShelf } from './GuideShelf'
import { Voice, FileInput } from './PromptTools'
import type { Attachment } from '../agents/attachment'
import { draftCalls } from '../agents/search'
import { departmentName } from '../core/departments'
import { GuideFinder, type Selection } from './GuideFinder'
import { Bub } from './Bub'
import { EditorState } from '@tiptap/pm/state'
import React, { useEffect, useRef, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import { guideExtensions } from './guideExtensions'
import { Bold, Italic, List, ListOrdered, Heading2, Undo2, Redo2, X } from 'lucide-react'
import type { Guide, Snapshot } from '../types'
import './notebook.css'
import { changedCases, runCases, runScope, pin, remembered } from '../knowledge/regression'
const api = window.inbox
const blank = { id: '', version: '', path: 'New guide', edited: false, body: '', local: true }
export function Notebook({
  state,
  close,
  topic,
  initial,
}: {
  state: Snapshot
  close: () => void
  initial?: Selection
  topic: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = state.accountId
  const [canEdit, permit] = useState(false)
  useEffect(() => {
    let active = true
    permit(false)
    api
      .guideShelf(id, { action: 'list', personal: false })
      .then((r) => {
        if (active) permit(r.canEdit)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [id, state.security?.epoch, state.security?.locked])
  const scope = runScope(state)
  const saved = remembered(scope)
  const [consent, allow] = useState('')
  const [testing, testingNow] = useState(false)
  const cancel = useRef(false)
  const activeScope = useRef(scope)
  useEffect(() => {
    activeScope.current = scope
    cancel.current = false
    return () => {
      cancel.current = true
    }
  }, [scope])
  const [docs, list] = useState<Awaited<ReturnType<typeof api.guides>>>([])
  const [doc, select] = useState<Guide>(blank),
    [body, set] = useState(''),
    [raw, source] = useState(false)
  const [busy, lock] = useState(false),
    [notice, say] = useState('')
  const [file, attach] = useState<Attachment>()
  const [chat, talk] = useState<string[]>([]),
    [request, ask] = useState(''),
    [proposal, propose] = useState('')
  const [tab, panel] = useState<'AI' | 'Team' | 'History'>('AI')
  const [versions, history] = useState<Awaited<ReturnType<typeof api.guideHistory>>>()
  useEffect(() => {
    let active = true
    history(undefined)
    if (tab === 'History' && doc.id)
      void api
        .guideHistory(id, doc.id)
        .then((result) => {
          if (active) history(result)
        })
        .catch(() => {
          if (active) say('Guide history unavailable.')
        })
    return () => {
      active = false
    }
  }, [id, doc.id, doc.version, tab])
  const [name, rename] = useState(''),
    [company, setCompany] = useState(false),
    [reviewer, assign] = useState('')
  const [access, grant] = useState<Awaited<ReturnType<typeof api.knowledgeAccess>>>()
  const [loaded, load] = useState<'read' | 'review' | ''>('')
  const [shared, remember] = useState('')
  const [edition, setEdition] = useState(1)
  const [incoming, receive] = useState<{ edition: number; body: string }>()
  const [checked, stamp] = useState(0)
  const [offline, fail] = useState(false)
  const [retry, checkAgain] = useState(0)
  useEffect(() => {
    receive(undefined)
    stamp(0)
    fail(false)
  }, [name, company, id, state.team.url, state.team.department, state.security?.epoch, loaded, edition])
  useEffect(() => {
    if (
      loaded !== 'read' ||
      !name ||
      !access ||
      busy ||
      incoming ||
      !state.team.url ||
      state.team.sharing?.knowledge === false
    )
      return
    let alive = true,
      timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      let slow = false
      try {
        const result = await api.guidance(id, name, company, undefined, 'latest:' + edition)
        if (!alive) return
        if (result) receive(JSON.parse(result))
        fail(false)
        stamp(Date.now())
      } catch {
        if (alive) fail(true)
        slow = true
      }
      if (alive)
        timer = setTimeout(
          poll,
          slow || document.hidden
            ? 30000
            : state.team.github || ['github', 's3'].includes(state.team.mode || '')
              ? 15000
              : 3000,
        )
    }
    void poll()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [
    loaded,
    name,
    access,
    busy,
    incoming,
    id,
    company,
    edition,
    state.team.url,
    state.team.mode,
    state.team.github,
    state.team.sharing?.knowledge,
    retry,
  ])
  const editor = useEditor({
    extensions: guideExtensions(),
    editorProps: { attributes: { 'data-voice': 'notebook' } },
    onUpdate: ({ editor }) => set(editor.getMarkdown()),
  })
  const dirty = body !== doc.body
  function replace(text: string) {
    set(text)
    if (text.length > 100000 || /<[!a-z/]/i.test(text)) source(true)
    else editor?.commands.setContent(text, { contentType: 'markdown', emitUpdate: false })
  }
  function reset(d: Guide) {
    allow('')
    select(d)
    if (editor) {
      editor.view.updateState(
        EditorState.create({ schema: editor.schema, plugins: editor.state.plugins }),
      )
    }
    source(false)
    replace(d.body)
    attach(undefined)
    talk([])
    ask('')
    propose('')
    load('')
    remember('')
    rename('')
  }
  function discard() {
    return (
      !busy &&
      (!(dirty || proposal || request) || window.confirm('Discard unsaved edits and AI suggestions?'))
    )
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return
    lock(true)
    say('')
    try {
      await fn()
    } catch (e) {
      say(String(e).split('Error: ').pop() || 'Could not finish. Try again.')
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    ref.current?.showModal()
    if (topic) {
      replace('# ' + topic + '\n\n## Question\n\n## Approved resolution\n\n## Exceptions and escalation')
      ask(
        'Interview me about this topic. Ask one question at a time about the problem, approved steps and exceptions. Do not propose a policy until I confirm the facts. Then write a reusable guide without customer details.',
      )
    }
    void run(async () => list(await api.guides(id)))
  }, [])
  const opened = useRef(false)
  useEffect(() => {
    if (!initial || opened.current || busy || !editor || editor.isDestroyed || !docs.length) return
    opened.current = true
    void run(async () => reset(await api.guide(id, initial.id)))
  }, [initial, busy, editor, docs])
  useEffect(() => {
    editor?.setEditable(!busy, false)
  }, [busy, editor])
  useEffect(() => {
    grant(undefined)
    assign('')
    load('')
    remember('')
    if (!state.team.url || state.team.sharing?.knowledge === false) return
    let current = true
    api
      .knowledgeAccess(id, company)
      .then((a) => {
        if (current) grant(a)
      })
      .catch((e) => {
        if (current) say(String(e))
      })
    return () => {
      current = false
    }
  }, [company, state.team.url, state.team.sharing?.knowledge, state.security?.epoch])
  function save(remove = false) {
    void run(async () => {
      const d = await api.saveGuide(id, doc.id, doc.version, remove ? null : body)
      if (remove) reset(d || blank)
      else if (d) select(d)
      list(await api.guides(id))
      say('Local index updated. Existing drafts are unchanged.')
      allow('')
      if (remove || !saved || consent !== scope || state.settings.provider === 'demo') return
      testingNow(true)
      try {
        const changes = await changedCases(api, id, saved)
        if (!changes.length) {
          say('Local index updated. Saved cases have unchanged evidence. No provider calls.')
          return
        }
        let done = 0
        await runCases(
          api,
          id,
          saved.cases,
          saved.results,
          changes,
          () => cancel.current || activeScope.current !== scope,
          (results) => {
            pin({ ...saved, results })
            done++
          },
        )
        say(
          'Local index updated. ' +
            done +
            ' of ' +
            changes.length +
            ' changed cases retested. See Backtest for results.',
        )
      } catch {
        say('Local index updated. Evaluation interrupted. Review remaining cases in Backtest.')
      } finally {
        testingNow(false)
        cancel.current = false
      }
    })
  }
  function team(action: string) {
    if (['read', 'review'].includes(action)) {
      if (!discard()) return
    } else if (['approve', 'publish', 'suggest'].includes(action) && !raw) {
      source(true)
      say('Check the full Markdown, including links, then confirm the action again.')
      return
    } else if (
      !window.confirm(
        action +
          ' “' +
          name +
          '” · ' +
          (company ? 'Company' : departmentName(state.departmentNames, state.team.department)) +
          '?',
      )
    )
      return
    void run(async () => {
      const updating = action === 'publish' && loaded === 'read'
      const op =
        action === 'read'
          ? 'latest:0'
          : updating
            ? 'update:' + edition
            : action === 'use'
              ? 'enable:' + edition
              : action
      const result = await api.guidance(id, name, company, body, op, updating ? shared : reviewer)
      if (action === 'read' && !result) throw Error('No shared guide with that name.')
      const latest = action === 'read' ? JSON.parse(result) : undefined
      const text = latest?.body ?? result
      if (action === 'read' || action === 'review') {
        reset(blank)
        setEdition(latest?.edition ?? 1)
        rename(name)
        replace(text)
        remember(text)
        source(true)
        load(action)
        say(
          action === 'review'
            ? 'Private suggestion. Check the exact text before approving.'
            : 'Review before enabling for future replies.',
        )
      } else {
        say(
          action === 'suggest'
            ? 'Sent privately. Give your reviewer the version name.'
            : action === 'use'
              ? 'Enabled for future drafts.'
              : action === 'forget'
                ? 'Removed from future drafts.'
                : 'Published. Give your team the version name.',
        )
        if (action === 'approve' || action === 'publish') {
          setEdition(updating ? edition + 1 : 1)
          load('read')
          remember(text)
          replace(text)
        }
      }
    })
  }
  const tools = [
    ['Heading', Heading2, () => editor?.chain().focus().toggleHeading({ level: 2 }).run()],
    ['Bold', Bold, () => editor?.chain().focus().toggleBold().run()],
    ['Italic', Italic, () => editor?.chain().focus().toggleItalic().run()],
    ['Bullets', List, () => editor?.chain().focus().toggleBulletList().run()],
    ['Numbered list', ListOrdered, () => editor?.chain().focus().toggleOrderedList().run()],
    ['Undo', Undo2, () => editor?.chain().focus().undo().run()],
    ['Redo', Redo2, () => editor?.chain().focus().redo().run()],
  ] as const
  const exit = () => {
    if (discard()) close()
  }
  return (
    <dialog
      className="notebook"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        exit()
      }}
    >
      <header>
        <Bub pose={tab === 'Team' ? 'heart' : raw ? 'type' : 'pencil'} />
        <h2>Knowledge editor</h2>
        <button aria-label="Close editor" onClick={exit}>
          <X size={15} />
        </button>
      </header>
      <div className="book">
        <GuideShelf>
          <button
            onClick={() => {
              if (discard()) {
                reset(blank)
                say('')
              }
            }}
          >
            + New guide
          </button>
          <GuideFinder
            account={id}
            docs={docs}
            selected={doc.id}
            initial={initial}
            open={(choice) => {
              if (discard()) void run(async () => reset(await api.guide(id, choice.id)))
            }}
          />
          {!docs.length && <p>Reindex your sources or write your first guide.</p>}
        </GuideShelf>
        <div className="page">
          <strong title={doc.path}>
            {doc.path}
            {dirty ? ' *' : ''}
          </strong>
          <div className="tools">
            <Voice field="notebook" disabled={busy} />
            {tools.map(([title, Icon, fn]) => (
              <button key={title} aria-label={title} title={title} disabled={busy || raw} onClick={fn}>
                <Icon size={15} />
              </button>
            ))}
            <button
              disabled={busy || (raw && (body.length > 100000 || /<[!a-z/]/i.test(body)))}
              onClick={() => {
                if (raw)
                  editor?.commands.setContent(body, { contentType: 'markdown', emitUpdate: false })
                source(!raw)
              }}
            >
              {raw ? 'Visual' : 'Markdown'}
            </button>
          </div>
          {raw ? (
            <textarea
              data-voice="notebook"
              aria-label="Markdown source"
              disabled={busy}
              value={body}
              onChange={(e) => set(e.target.value)}
            />
          ) : (
            <EditorContent className="paper" editor={editor} />
          )}
          <small>
            Saved to this account’s index. Source files stay unchanged. Visual editing may normalize
            Markdown.
          </small>
          {saved &&
            state.settings.provider !== 'demo' &&
            (testing ? (
              <button
                onClick={() => {
                  cancel.current = true
                }}
              >
                Stop after current test
              </button>
            ) : (
              <label>
                <input
                  type="checkbox"
                  checked={consent === scope}
                  disabled={busy}
                  onChange={(e) => allow(e.target.checked ? scope : '')}
                />
                On this save only, send changed cases from{' '}
                {departmentName(state.departmentNames, saved.department) || 'this account'}, human
                replies and guides the agent requests to {state.settings.provider} for up to{' '}
                {saved.cases.length * (draftCalls + 1)} calls.
              </label>
            ))}
          <div className="tools">
            {canEdit && doc.edited && (
              <button
                disabled={busy}
                onClick={() => {
                  if (confirm('Remove saved local edits and version history?')) save(true)
                }}
              >
                {doc.local ? 'Delete' : 'Restore source'}
              </button>
            )}
            <button
              disabled={!canEdit || busy || !dirty || !body.trim() || loaded === 'review'}
              className="primary"
              onClick={() => save()}
            >
              {canEdit ? 'Save & index' : 'Read only'}
            </button>
          </div>
        </div>
        <div className="coach">
          <div className="tools">
            {(['AI', 'Team', 'History'] as const).map((x) => (
              <button className={tab === x ? 'chosen' : ''} key={x} onClick={() => panel(x)}>
                {x === 'AI' ? 'Ask AI' : x === 'History' ? 'History' : 'Share & review'}
              </button>
            ))}
          </div>
          {tab === 'History' ? (
            <>
              <small>
                Last 10 local edits. Restore opens a draft for review. Save to update the index.
              </small>
              {!doc.id || versions?.length === 0 ? (
                <p>No earlier edits.</p>
              ) : (
                versions?.map((v) => (
                  <details key={v.version}>
                    <summary>{new Date(v.at).toLocaleString()}</summary>
                    <pre>{v.body}</pre>
                    <button
                      disabled={busy || loaded === 'review'}
                      onClick={() => {
                        if (discard()) {
                          reset(doc)
                          replace(v.body)
                          say('Restored for review. Save to apply.')
                        }
                      }}
                    >
                      Restore as draft
                    </button>
                  </details>
                ))
              )}
            </>
          ) : tab === 'AI' ? (
            <>
              <small>
                {state.settings.provider === 'demo'
                  ? 'Connect an AI agent in Settings to edit guides.'
                  : 'Sends this guide and recent chat to ' +
                    state.settings.provider +
                    '. Review changes before saving.'}
              </small>
              {chat.map((line, i) => (
                <div className="turn" key={i}>
                  {line}
                </div>
              ))}
              {proposal && (
                <>
                  <pre>{proposal}</pre>
                  <div className="tools">
                    <button
                      onClick={() => {
                        replace(proposal)
                        propose('')
                      }}
                    >
                      Apply edit
                    </button>
                    <button onClick={() => propose('')}>Discard</button>
                  </div>
                </>
              )}
              <textarea
                data-voice="guide question"
                placeholder="Ask a question or describe your edit…"
                disabled={busy}
                maxLength={2000}
                value={request}
                onChange={(e) => ask(e.target.value)}
              />
              <div className="promptExtras">
                <Voice field="guide question" disabled={busy} />
                <FileInput disabled={busy} value={file} change={attach} />
              </div>
              <button
                className="primary"
                disabled={
                  busy ||
                  !!proposal ||
                  !request.trim() ||
                  state.settings.provider === 'demo' ||
                  body.length > 24000
                }
                onClick={() =>
                  void run(async () => {
                    const r = await api.reviseGuide(id, {
                      document: body,
                      discussion: chat.slice(-8),
                      request,
                      file,
                    })
                    attach(undefined)
                    talk([...chat, request, r.answer])
                    ask('')
                    propose(r.proposal || '')
                  })
                }
              >
                Ask for changes
              </button>
              {body.length > 24000 && <small>AI editing supports up to 24,000 characters.</small>}
            </>
          ) : (
            <>
              {state.team.sharing?.knowledge === false ? (
                <p>Knowledge sharing is off for this project.</p>
              ) : !state.team.url ? (
                <p>Connect encrypted team sharing to exchange reviewed guides.</p>
              ) : (
                <>
                  <select
                    disabled={busy}
                    value={company ? 'company' : 'department'}
                    onChange={(e) => setCompany(e.target.value === 'company')}
                  >
                    <option value="department">
                      {departmentName(state.departmentNames, state.team.department)}
                    </option>
                    <option value="company">Whole company</option>
                  </select>
                  <small>{access?.role} · Choose a guide name. Keep customer details private.</small>
                  <input
                    placeholder="refunds"
                    value={name}
                    disabled={busy}
                    onChange={(e) => {
                      rename(e.target.value)
                      load('')
                    }}
                  />
                  <button disabled={!name || busy} onClick={() => team('read')}>
                    Open published guide
                  </button>
                  {loaded === 'read' && (
                    <>
                      <small role="status">
                        Version {edition} ·{' '}
                        {offline
                          ? 'Reconnecting…'
                          : incoming
                            ? 'Update ready'
                            : checked
                              ? 'Checked ' + new Date(checked).toLocaleTimeString()
                              : 'Checking…'}
                      </small>
                      {offline && <button onClick={() => checkAgain((n) => n + 1)}>Retry</button>}
                      {incoming && (
                        <MergeReview
                          key={JSON.stringify([
                            id,
                            name,
                            company,
                            edition,
                            incoming.edition,
                            state.settings.provider,
                          ])}
                          account={id}
                          provider={state.settings.provider}
                          base={shared}
                          local={body}
                          remote={incoming.body}
                          disabled={busy}
                          accept={(text) => {
                            setEdition(incoming.edition)
                            remember(incoming.body)
                            replace(text)
                            source(true)
                            receive(undefined)
                            propose('')
                            say('Review the result. Nothing has been published.')
                          }}
                        />
                      )}
                      <button
                        disabled={busy || !!incoming || body !== shared}
                        onClick={() => team('use')}
                      >
                        Use in future drafts
                      </button>
                      <button disabled={busy} onClick={() => team('forget')}>
                        Stop using
                      </button>
                    </>
                  )}
                  {access?.role === 'contributor' && (
                    <>
                      <select value={reviewer} disabled={busy} onChange={(e) => assign(e.target.value)}>
                        <option value="">Select reviewer</option>
                        {access.reviewers.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.label}
                          </option>
                        ))}
                      </select>
                      <button
                        disabled={busy || !reviewer || !name || !body.trim()}
                        onClick={() => team('suggest')}
                      >
                        Submit privately
                      </button>
                    </>
                  )}
                  {access?.role === 'publisher' && (
                    <>
                      <button disabled={busy || !name} onClick={() => team('review')}>
                        Open suggestion
                      </button>
                      {loaded === 'review' ? (
                        <button
                          className="primary"
                          disabled={busy || body !== shared}
                          onClick={() => team('approve')}
                        >
                          Approve & publish
                        </button>
                      ) : (
                        <button
                          className="primary"
                          disabled={
                            busy ||
                            !name ||
                            !body.trim() ||
                            !!incoming ||
                            (loaded === 'read' && body === shared)
                          }
                          onClick={() => team('publish')}
                        >
                          {loaded === 'read' ? 'Publish changes' : 'Publish version'}
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
      <div role="status">{busy ? 'Working…' : notice || 'Private until you choose to share.'}</div>
    </dialog>
  )
}
