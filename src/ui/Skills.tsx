import { departmentName } from '../core/departments'
import { DepartmentField } from './DepartmentField'
import { Bub } from './Bub'
import { useEffect, useRef, useState } from 'react'
import { Check, FolderOpen, Plus, Upload, X } from 'lucide-react'
import type { Snapshot } from '../types'
import './skills.css'

type Props = { state: Snapshot; close: () => void; refresh: () => Promise<void> }
const empty = {
  name: '',
  description: '',
  body: '',
  audience: 'company' as 'company' | 'department',
  department: '',
}
export function Skills({ state, close, refresh }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [accountId] = useState(state.accountId)
  const account = state.projects
    .find((p) => p.id === state.projectId)
    ?.accounts.find((a) => a.id === accountId)
  const [root, folder] = useState(state.skills.root)
  const [company, include] = useState(state.skills.company || !state.skills.root)
  const [department, scope] = useState(state.skills.department)
  const [step, show] = useState<'library' | 'write' | 'review'>('library')
  const [draft, set] = useState(empty)
  const [checked, confirm] = useState(false)
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const [notice, report] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const changed = accountId !== state.accountId
  const stop = busy || changed
  const skill = {
    ...draft,
    name: draft.name.trim(),
    description: draft.description.trim(),
    body: draft.body.trim(),
    department: draft.audience === 'company' ? '' : draft.department.trim(),
  }
  const ready =
    root &&
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(skill.name) &&
    skill.description &&
    skill.body &&
    (skill.audience === 'company' || skill.department)
  async function run(task: () => Promise<void>) {
    if (stop) return
    lock(true)
    warn('')
    report('')
    try {
      await task()
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e))
    } finally {
      lock(false)
    }
  }
  function subscribe(remove: boolean) {
    void run(async () => {
      await window.inbox.subscribeSkills(
        accountId,
        remove ? '' : root,
        !remove && company,
        remove ? '' : department.trim(),
      )
      if (remove) {
        folder('')
        scope('')
        include(true)
      }
      report(remove ? 'Subscription removed. Shared files remain in the folder.' : 'Subscription saved.')
      await refresh()
    })
  }
  function publish() {
    if (!checked || !ready || step !== 'review') return
    void run(async () => {
      const path = await window.inbox.publishSkill(accountId, root, skill)
      set(empty)
      show('library')
      confirm(false)
      report('Published to ' + path)
      await refresh()
    })
  }
  function exit() {
    if (!busy && (!draft.body.trim() || window.confirm('Discard this unpublished skill?'))) close()
  }
  return (
    <dialog
      ref={dialog}
      className="skills"
      aria-labelledby="skills-title"
      onCancel={(e) => {
        e.preventDefault()
        exit()
      }}
    >
      <header>
        <Bub pose={({ library: 'wand', write: 'type', review: 'check' } as const)[step]} />
        <h2 id="skills-title">
          {step === 'library'
            ? 'Shared skills'
            : step === 'write'
              ? 'Write a skill'
              : 'Review before publishing'}
        </h2>
        <button aria-label="Close" className="icon" disabled={busy} onClick={exit}>
          <X />
        </button>
      </header>
      <div className="scroll skills-body" key={step}>
        <p className="skills-account">
          {account?.label} · {account?.host || 'Demo'}
        </p>
        <fieldset disabled={stop}>
          <label>Shared folder</label>
          <div className="line">
            <code>{root || 'No folder selected'}</code>
            {step !== 'review' && (
              <button
                type="button"
                onClick={() =>
                  run(async () => {
                    const path = await window.inbox.chooseFolder()
                    if (path) folder(path)
                  })
                }
              >
                <FolderOpen />
                Choose folder
              </button>
            )}
          </div>
          <p>
            Use a trusted shared drive or synced folder. Operating system and drive permissions control
            who can read or edit these files. Audience filters only control discovery.
          </p>
          {step === 'library' ? (
            <>
              <h3>Subscribe this account</h3>
              <label className="line">
                <input type="checkbox" checked={company} onChange={(e) => include(e.target.checked)} />
                Include company skills
              </label>
              <label>
                {state.departmentNames && Object.keys(state.departmentNames).length ? (
                  <>
                    Department (optional)
                    <DepartmentField
                      names={state.departmentNames}
                      value={department}
                      change={scope}
                      empty="No department"
                    />
                  </>
                ) : (
                  <>
                    Department ID (optional)
                    <input
                      placeholder="Exact ID from the ticket"
                      value={department}
                      onChange={(e) => scope(e.target.value)}
                    />
                  </>
                )}
              </label>
              <p>Matching guidance may be sent to the configured AI provider when drafting replies.</p>
              <div className="line">
                <button
                  disabled={!root || (!company && !department.trim())}
                  onClick={() => subscribe(false)}
                >
                  <Check />
                  Save subscription
                </button>
                {state.skills.root && (
                  <button className="link" onClick={() => subscribe(true)}>
                    Disconnect
                  </button>
                )}
              </div>
              <h3>Subscribed skills · {state.skills.titles.length}</h3>
              {state.skills.root && <code>{state.skills.root}</code>}
              {state.skills.titles.length ? (
                <ul>
                  {state.skills.titles.map((title, i) => (
                    <li key={i}>{title}</li>
                  ))}
                </ul>
              ) : (
                <p>No shared skills loaded for this account yet.</p>
              )}
            </>
          ) : step === 'write' ? (
            <>
              <h3>Portable SKILL.md</h3>
              <p>
                Write reusable instructions by hand. Omit customer details, raw conversations, internal
                notes and credentials.
              </p>
              <label>
                Audience
                <select
                  value={draft.audience}
                  onChange={(e) => set({ ...draft, audience: e.target.value as typeof draft.audience })}
                >
                  <option value="company">Company</option>
                  <option value="department">Department</option>
                </select>
              </label>
              {draft.audience === 'department' && (
                <label>
                  {state.departmentNames && Object.keys(state.departmentNames).length ? (
                    <>
                      Department
                      <DepartmentField
                        names={state.departmentNames}
                        value={draft.department}
                        change={(department) => set({ ...draft, department })}
                        empty=""
                      />
                    </>
                  ) : (
                    <>
                      Department ID
                      <input
                        maxLength={100}
                        value={draft.department}
                        onChange={(e) => set({ ...draft, department: e.target.value })}
                      />
                    </>
                  )}
                </label>
              )}
              <label>
                Skill name
                <input
                  placeholder="guest-post-policy"
                  maxLength={64}
                  value={draft.name}
                  onChange={(e) => set({ ...draft, name: e.target.value })}
                />
              </label>
              <p>Use lowercase letters, digits and single hyphens.</p>
              <label>
                When to use this skill
                <input
                  value={draft.description}
                  maxLength={1024}
                  onChange={(e) => set({ ...draft, description: e.target.value })}
                />
              </label>
              <label>
                Instructions (Markdown)
                <textarea
                  maxLength={12000}
                  rows={7}
                  placeholder="Describe the approved policy, its scope and exceptions…"
                  value={draft.body}
                  onChange={(e) => set({ ...draft, body: e.target.value })}
                />
              </label>
            </>
          ) : (
            <>
              <h3>
                {skill.audience === 'company'
                  ? 'Company'
                  : 'Department · ' + departmentName(state.departmentNames, skill.department)}{' '}
                / {skill.name} / SKILL.md
              </h3>
              <pre>
                {[
                  '---',
                  'name: ' + skill.name,
                  'description: ' + JSON.stringify(skill.description),
                  'metadata:',
                  '  version: "1"',
                  '  approval: "manually-curated"',
                  '  audience: ' + JSON.stringify(skill.audience),
                  '  department: ' + JSON.stringify(skill.department),
                  '---',
                  '',
                  skill.body,
                  '',
                ].join('\n')}
              </pre>
              <label className="line">
                <input type="checkbox" checked={checked} onChange={(e) => confirm(e.target.checked)} />I
                reviewed the instructions, destination and audience. This content is approved for sharing
                and contains no private ticket data.
              </label>
            </>
          )}
        </fieldset>
      </div>
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
      {(error || changed) && (
        <div className="notice error" role="alert">
          {changed ? 'Account changed. Close this panel and reopen it.' : error}
        </div>
      )}
      <footer>
        {step === 'library' ? (
          <button
            className="primary"
            disabled={stop}
            onClick={() => {
              show('write')
              warn('')
              report('')
            }}
          >
            <Plus />
            Write a skill
          </button>
        ) : (
          <>
            <button
              disabled={busy}
              onClick={() => {
                show(step === 'write' ? 'library' : 'write')
                confirm(false)
                warn('')
              }}
            >
              Back
            </button>
            {step === 'write' ? (
              <button className="primary" disabled={stop || !ready} onClick={() => show('review')}>
                Preview skill
              </button>
            ) : (
              <button className="primary" disabled={stop || !checked} onClick={publish}>
                <Upload />
                Publish skill
              </button>
            )}
          </>
        )}
      </footer>
    </dialog>
  )
}
