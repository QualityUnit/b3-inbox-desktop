import React, { useState, useRef, useLayoutEffect } from 'react'
import { PanelDivider, usePanelWidth } from './PanelDivider'

export function GuideShelf({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [layout, update] = useState({ width: 1000, book: false, chat: false })
  useLayoutEffect(() => {
    const grid = ref.current!.parentElement!
    const measure = () => {
      const book = grid.classList.contains('book')
      update({
        width: grid.clientWidth,
        book,
        chat: book || (grid.classList.contains('withChat') && window.innerWidth > 980),
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    const watch = new MutationObserver(measure)
    watch.observe(grid, { attributes: true, attributeFilter: ['class'] })
    observer.observe(grid)
    return () => {
      observer.disconnect()
      watch.disconnect()
    }
  }, [])
  const { width, book, chat } = layout
  const center = book ? 330 : 300
  const ai = usePanelWidth(
    'layout.ask.width',
    Math.min(440, width * (book ? 0.28 : 0.3)),
    285,
    Math.max(285, Math.min(720, width - 195 - center)),
  )
  const shelf = usePanelWidth(
    'knowledge.shelf.width',
    270,
    195,
    Math.max(195, Math.min(560, width - (chat ? ai.width + center : 330))),
  )
  useLayoutEffect(() => {
    ref.current!.parentElement!.style.setProperty('--ask-width', ai.width + 'px')
  }, [ai.width])
  return (
    <>
      <div ref={ref} className="guideShelf" style={{ width: shelf.width }}>
        <div className="shelf">{children}</div>
        <PanelDivider label="Resize knowledge panel" panel={shelf} />
      </div>
      {chat && <PanelDivider label="Resize Ask AI panel" right panel={ai} />}
    </>
  )
}
