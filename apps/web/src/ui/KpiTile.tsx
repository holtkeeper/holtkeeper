import type { ReactNode } from 'react'

import { AnimatedNumber } from './AnimatedNumber.tsx'
import { type StatusTone, statusColor } from './colors.ts'
import { Sparkline } from './Sparkline.tsx'

/**
 * A headline number tinted in its tone: a dotted label, the value with its unit, a 7-day
 * sparkline and a line under it (usually the change against last week).
 *
 * @public
 */
export function KpiTile({
  label,
  value,
  format,
  unit,
  tone,
  points,
  pointFormat,
  footer,
}: {
  label: string
  value: number
  format?: (value: number) => string
  unit?: ReactNode
  tone: StatusTone
  points: readonly { at: string; value: number }[]
  /** Tooltip text of a sparkline point. */
  pointFormat?: (value: number) => string
  footer?: ReactNode
}) {
  const color = statusColor[tone]
  return (
    <section
      aria-label={label}
      className="flex min-w-0 flex-col gap-2 rounded-[10px] border px-3.5 py-3"
      style={{
        borderColor: `color-mix(in oklab, ${color} 28%, var(--line))`,
        background: `color-mix(in oklab, ${color} 7%, var(--sunk))`,
      }}
    >
      <div className="flex items-center gap-1.5 text-[12px] font-medium text-muted">
        <span aria-hidden className="size-1.5 rounded-full" style={{ background: color }} />
        {label}
      </div>
      <div className="flex items-end justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <AnimatedNumber
            value={value}
            className="text-[26px] leading-none font-semibold tracking-tight"
            {...(format ? { format } : {})}
          />
          {unit ? <span className="truncate text-xs text-muted">{unit}</span> : null}
        </div>
        <div className="w-28 shrink-0">
          <Sparkline
            points={points}
            label={`${label}, last 7 days`}
            color={color}
            height={34}
            {...(pointFormat ? { format: pointFormat } : {})}
          />
        </div>
      </div>
      {footer ? <div className="text-xs text-muted">{footer}</div> : null}
    </section>
  )
}
