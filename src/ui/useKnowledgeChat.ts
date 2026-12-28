import type { Attachment } from '../agents/attachment'
import { useState, useRef } from 'react'
import type { LibraryReply } from '../agents/library'
import type { Snapshot } from '../types'
type Turn = { question: string; reply: LibraryReply }
type Request = { file?: Attachment; text: string; selected?: string; start: number; error?: string }
type Chat = { file?: Attachment; turns: Turn[]; request?: Request; question: string }
const empty: Chat = { turns: [], question: '' }
export function useKnowledgeChat(state: Snapshot) {
  const s = state.settings
  const scope = JSON.stringify([state.accountId, s.host, s.department, s.provider])
  const [current, set] = useState({ scope, chat: empty })
  const active = useRef(scope)
  active.current = scope
  const chat = current.scope === scope ? current.chat : empty
  const sending = useRef<Request | undefined>(undefined)
  if (current.scope !== scope) {
    sending.current = undefined
    set({ scope, chat: empty })
  }
  const change = (patch: Partial<Chat>) =>
    set((old) => (old.scope === scope ? { scope, chat: { ...old.chat, ...patch } } : old))
  async function send(text: string, selected?: string, file?: Attachment) {
    text = text.trim()
    if (!text || sending.current) return
    const request = { text, selected, file, start: Date.now() }
    sending.current = request
    change({ question: '', request })
    const history = chat.turns.slice(-4).flatMap((t) => [
      { role: 'user', text: t.question },
      { role: 'assistant', text: t.reply.answer.slice(0, 4000) },
    ])
    try {
      const reply = await window.inbox.askKnowledge(state.accountId, {
        question: text,
        history,
        file,
        selected,
      })
      if (!reply?.answer?.trim()) throw Error('The provider returned an empty answer.')
      if (sending.current === request && active.current === scope)
        change({
          file: undefined,
          request: undefined,
          turns: [...chat.turns, { question: text, reply }],
        })
    } catch (e) {
      if (sending.current === request && active.current === scope)
        change({
          request: { ...request, error: String(e).split('Error: ').pop() || 'Request failed.' },
          question: text,
          file,
        })
    } finally {
      if (sending.current === request) sending.current = undefined
    }
  }
  return { ...chat, change, send }
}
