import { useLayoutEffect, useRef, useState } from 'react'

export const rowHeight = 148
// Keep the scroll track within Chromium layout limits, even for a million tickets.
const maxTrack = 24_000_000
export function rowWindow(count: number, height: number, top: number) {
  const total = count * rowHeight
  const track = Math.min(total, maxTrack)
  const ratio = track === total ? 1 : (total - height) / (track - height)
  const scroll = Math.max(0, Math.min(top, track - height))
  const logical = scroll * ratio
  const first = Math.floor(logical / rowHeight)
  const start = Math.max(0, first - 6)
  const end = Math.min(count, first + Math.ceil(height / rowHeight) + 7)
  const space = track - (end - start) * rowHeight
  const above = Math.max(0, Math.min(space, Math.round(scroll - logical + start * rowHeight)))
  return { start, end, above, below: space - above, ratio, logical }
}
export function useRows(count: number, position: number, identity?: string) {
  const ref = useRef<HTMLDivElement>(null)
  const [viewport, set] = useState({ top: 0, height: 960 })
  const virtual = count > 80
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !virtual) return
    const update = () => {
      const top = el.scrollTop,
        height = el.clientHeight
      set((old) => (old.top === top && old.height === height ? old : { top, height }))
    }
    const resize = new ResizeObserver(update)
    resize.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      resize.disconnect()
      el.removeEventListener('scroll', update)
    }
  }, [virtual, count])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || position < 0) return
    if (!virtual) {
      el.querySelector('.current')?.scrollIntoView({ block: 'nearest' })
      return
    }
    const top = position * rowHeight
    const { ratio, logical } = rowWindow(count, el.clientHeight, el.scrollTop)
    if (top < logical) el.scrollTop = Math.floor(top / ratio)
    else if (top + rowHeight > logical + el.clientHeight)
      el.scrollTop = Math.ceil((top + rowHeight - el.clientHeight) / ratio)
  }, [virtual, position, identity])
  const range = virtual
    ? rowWindow(count, viewport.height, viewport.top)
    : { start: 0, end: count, above: 0, below: 0 }
  return { ref, virtual, ...range }
}
