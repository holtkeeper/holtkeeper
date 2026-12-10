import type { ReactNode } from 'react'
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts'

/** One slice of a `Donut`: a CSS color, so callers pass tokens such as `var(--sev-high)`. */
export interface DonutSlice {
  label: string
  value: number
  color: string
}

/**
 * A small ring of shares with the total (or `center`) in the middle. Decorative colors only: the
 * accessible name lists every slice, and callers show a legend next to it.
 *
 * @public
 */
export function Donut({
  slices,
  label,
  center,
  caption,
  size = 120,
}: {
  slices: readonly DonutSlice[]
  label: string
  center?: ReactNode
  caption?: ReactNode
  size?: number
}) {
  const filled = slices.filter((slice) => slice.value > 0)
  const total = filled.reduce((sum, slice) => sum + slice.value, 0)
  const data = filled.length ? filled : [{ label: 'None', value: 1, color: 'var(--line-strong)' }]
  return (
    <div
      role="img"
      aria-label={`${label}: ${slices.map((slice) => `${slice.value} ${slice.label}`).join(', ')}`}
      className="relative shrink-0"
      style={{ width: size, height: size }}
    >
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={[...data]}
            dataKey="value"
            nameKey="label"
            innerRadius="68%"
            outerRadius="100%"
            paddingAngle={filled.length > 1 ? 2 : 0}
            stroke="none"
            isAnimationActive
            animationDuration={700}
          >
            {data.map((slice) => (
              <Cell key={slice.label} fill={slice.color} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="mono text-[22px] leading-none font-semibold tabular">
          {center ?? total}
        </span>
        {caption ? <span className="mt-1 text-[11px] text-muted">{caption}</span> : null}
      </div>
    </div>
  )
}
