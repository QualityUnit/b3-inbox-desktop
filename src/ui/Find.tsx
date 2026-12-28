import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronUp, ChevronDown, X } from 'lucide-react'
export function Find() {
  const [host, setHost] = useState<HTMLElement>()
  const [query, type] = useState('')
  const [count, display] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const sequence = useRef(0)
  function close(restore = true) {
    sequence.current++
    setHost(undefined)
    display('')
    void window.inbox.findText('')
    if (restore) requestAnimationFrame(() => previous.current?.focus({ preventScroll: true }))
  }
  function find(text: string, next?: boolean) {
    const token = ++sequence.current
    void window.inbox
      .findText(text, next)
      .then((value) => {
        if (sequence.current === token) display(value)
      })
      .catch(() => {
        if (sequence.current === token) display('Unavailable')
      })
  }
  useEffect(() => {
    if (!host) return
    field.current?.focus()
    field.current?.select()
    const closed = () => close(false)
    host.addEventListener('close', closed)
    return () => host.removeEventListener('close', closed)
  }, [host])
  useEffect(() => {
    if (!host) return
    const timer = setTimeout(() => find(query), 100)
    return () => clearTimeout(timer)
  }, [host, query])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.isComposing) return
      const mod = (e.metaKey || e.ctrlKey) && !e.altKey
      if (host && e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
        return
      }
      if (host && (e.key === 'F3' || (mod && e.key.toLowerCase() === 'g'))) {
        e.preventDefault()
        find(query, !e.shiftKey)
        return
      }
      if (!mod || e.key.toLowerCase() !== 'f') return
      e.preventDefault()
      e.stopPropagation()
      const modal =
        document.activeElement?.closest('dialog[open]') ||
        [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1)
      const root = modal || document.body
      if (e.shiftKey) {
        const search = [
          ...root.querySelectorAll<HTMLInputElement>(
            '.guide-finder input[type=search],input[aria-label="Search tickets"],input[type=search]',
          ),
        ].find((x) => x.getClientRects().length)
        if (search) {
          if (host) close(false)
          search.focus()
          search.select()
          return
        }
      }
      if (!field.current) previous.current = document.activeElement as HTMLElement
      setHost(root as HTMLElement)
      field.current?.focus()
      field.current?.select()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [host, query])
  return host
    ? createPortal(
        <div role="search" className="findText">
          <input
            aria-label="Find in this view"
            placeholder="Find in this view"
            maxLength={256}
            ref={field}
            value={query}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                find(query, !e.shiftKey)
              }
            }}
          />
          <small role="status">{count}</small>
          <button type="button" aria-label="Previous match" onClick={() => find(query, false)}>
            <ChevronUp size={16} />
          </button>
          <button type="button" aria-label="Next match" onClick={() => find(query, true)}>
            <ChevronDown size={16} />
          </button>
          <button type="button" aria-label="Close find" onClick={() => close()}>
            <X size={16} />
          </button>
        </div>,
        host,
      )
    : null
}
