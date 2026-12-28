import { bubbles, groupBubbles, type CountedGroup, type Point } from '../knowledge/plot'
export function Bubbles({
  points = [],
  groups,
  peak,
  previous,
  coverage,
  choose,
  color,
  active,
}: {
  points?: Point[]
  groups?: CountedGroup[]
  peak: number
  previous?: Point[]
  coverage?: (name: string) => number
  choose: (label: string) => void
  color: (label: string) => string
  active: (label: string) => boolean
}) {
  const before = new Map(previous ? bubbles(previous, peak).map((b) => [b.label, b]) : [])
  const layout = groups ? groupBubbles(groups, peak) : bubbles(points, peak)
  const palette = [...new Set(layout.map((b) => color(b.label)))]
  return (
    <svg className="bubbles" viewBox="0 0 600 380" aria-label="Topic clusters by ticket count">
      <defs>
        {palette.map((c, i) => (
          <radialGradient id={'orb' + i} key={c} cx="30%" cy="20%" r="85%">
            <stop stopColor="white" stopOpacity=".33" />
            <stop offset=".52" stopColor={c} />
            <stop offset="1" stopColor="#04182e" stopOpacity=".35" />
          </radialGradient>
        ))}
      </defs>
      {layout.map((b) => {
        const tone = color(b.label)
        const ratio = coverage?.(b.label)
        const labelY = b.y + b.r + 28 < 380 ? b.r + 22 : -b.r - 14
        const labelX = Math.max(70 - b.x, Math.min(530 - b.x, 0))
        const visible =
          layout.length <= 16 &&
          !layout.some(
            (q) =>
              q !== b &&
              Math.abs(q.x - b.x - labelX) < q.r + 65 &&
              Math.abs(q.y - b.y - labelY) < q.r + 12,
          )

        const old = before.get(b.label)
        const delta = b.n - (old?.n || 0)
        const change = previous && delta ? (delta > 0 ? ' +' : ' ') + delta : ''
        return (
          <g
            key={b.label}
            className="bubble"
            style={{ transform: 'translate(' + b.x + 'px,' + b.y + 'px)' }}
            opacity={active(b.label) ? 1 : 0.28}
            onClick={() => choose(b.label)}
          >
            <title>
              {b.label} · {b.n} tickets{change}
            </title>
            <circle style={{ r: b.r + 'px' }} fill={tone} />
            <circle style={{ r: b.r + 'px' }} fill={'url(#orb' + palette.indexOf(tone) + ')'} />
            {ratio !== undefined && (
              <>
                <circle style={{ r: b.r + 4 + 'px' }} stroke="#ffffff30" strokeWidth="2.5" fill="none" />
                <circle
                  style={{ r: b.r + 4 + 'px' }}
                  transform="rotate(-90)"
                  pathLength="100"
                  strokeDasharray={100 * ratio + ' 100'}
                  stroke={tone}
                  strokeWidth="2.5"
                  fill="none"
                />
              </>
            )}
            {visible && (
              <text
                x={labelX}
                y={labelY}
                textAnchor="middle"
                fill="#eff9ff"
                fontSize="12"
                fontWeight="600"
              >
                {b.label.length > 19 ? b.label.slice(0, 17) + '…' : b.label}
              </text>
            )}
            {b.r >= 9 && (
              <text
                textAnchor="middle"
                dominantBaseline="central"
                fill="white"
                fontWeight="700"
                fontSize={Math.min(21, b.r * 0.95)}
              >
                {b.n}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}
