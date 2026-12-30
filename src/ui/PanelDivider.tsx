import { useLayoutEffect, useRef, useState } from 'react'
import './panelDivider.css'

export function usePanelWidth(key: string, initial: number, min: number, max: number) {
  const [preferred, set] = useState(() => {
    try {
      return Number(localStorage.getItem(key)) || 0
    } catch {
      return 0
    }
  })
  const clamp = (n: number) => Math.round(Math.max(min, Math.min(max, n)))
  const width = clamp(preferred || initial)
  function change(n?: number) {
    const value = n === undefined ? 0 : clamp(n)
    set(value)
    try {
      if (value) localStorage.setItem(key, String(value))
      else localStorage.removeItem(key)
    } catch {}
  }
  return { width, min, max, change }
}

export function PanelDivider({
  label,
  panel,
  right = false,
}: {
  label: string
  panel: ReturnType<typeof usePanelWidth>
  right?: boolean
}) {
  const start = useRef(0)
  const { width, min, max, change } = panel
  const direction = right ? -1 : 1
  return (
    <span
      className={'panelDivider' + (right ? ' rightDivider' : '')}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={width + ' pixels'}
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      onDoubleClick={() => change()}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        e.preventDefault()
        start.current = width - direction * e.clientX
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) change(start.current + direction * e.clientX)
      }}
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(e.key)) return
        e.preventDefault()
        change(
          e.key === 'Home'
            ? min
            : e.key === 'End'
              ? max
              : e.key === 'Enter'
                ? undefined
                : width + direction * (e.key === 'ArrowRight' ? 16 : -16),
        )
      }}
    />
  )
}

export function SidebarDivider() {
  const ref = useRef<HTMLDivElement>(null)
  const [available, size] = useState(window.innerWidth)
  const panel = usePanelWidth(
    'layout.sidebar.width',
    Math.min(258, available * 0.16),
    194,
    Math.max(194, Math.min(480, available - 790)),
  )
  useLayoutEffect(() => {
    const shell = ref.current!.parentElement!
    const observer = new ResizeObserver(() => size(shell.clientWidth))
    observer.observe(shell)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    ref.current!.parentElement!.style.setProperty('--sidebar-width', panel.width + 'px')
  }, [panel.width])
  return (
    <div ref={ref} className="sidebarEdge">
      <PanelDivider label="Resize sidebar" panel={panel} />
    </div>
  )
}
