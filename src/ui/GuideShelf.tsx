import React, { useState, useRef, useLayoutEffect } from 'react'
const storage = 'knowledge.shelf.width'
export function GuideShelf({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [max, limit] = useState(460)
  const [preferred, size] = useState(() => {
    try {
      return Number(localStorage.getItem(storage)) || 270
    } catch {
      return 270
    }
  })
  const min = 195
  const width = Math.min(max, Math.max(min, preferred))
  useLayoutEffect(() => {
    const grid = ref.current!.parentElement!
    const measure = () => {
      const reserve = grid.classList.contains('book')
        ? grid.clientWidth * 0.28 + 330
        : grid.classList.contains('withChat')
          ? Math.min(440, Math.max(285, grid.clientWidth * 0.3)) + 300
          : 330
      limit(Math.max(min, Math.min(560, Math.floor(grid.clientWidth - reserve))))
    }
    const observer = new ResizeObserver(measure)
    const watch = new MutationObserver(measure)
    watch.observe(grid, { attributes: true, attributeFilter: ['class'] })
    observer.observe(grid)
    return () => {
      observer.disconnect()
      watch.disconnect()
    }
  }, [])
  const move = (n: number) => {
    const value = Math.round(Math.min(max, Math.max(min, n)))
    size(value)
    try {
      localStorage.setItem(storage, String(value))
    } catch {}
  }
  return (
    <div ref={ref} className="guideShelf" style={{ width }}>
      <div className="shelf">{children}</div>
      <div
        role="separator"
        aria-label="Resize knowledge panel"
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        tabIndex={0}
        title="Drag to resize · Double-click to reset"
        onDoubleClick={() => move(270)}
        onPointerDown={(e) => {
          if (e.button === 0) {
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
          }
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId) && ref.current)
            move(e.clientX - ref.current.getBoundingClientRect().left)
        }}
        onKeyDown={(e) => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
            e.preventDefault()
            move(
              e.key === 'Home'
                ? min
                : e.key === 'End'
                  ? max
                  : width + (e.key === 'ArrowRight' ? 16 : -16),
            )
          }
        }}
      />
    </div>
  )
}
