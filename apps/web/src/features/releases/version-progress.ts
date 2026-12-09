import type { Segment } from '../../ui/SegmentBar.tsx'
import type { Tick } from '../../ui/TickStrip.tsx'

/**
 * The progress bar of a version's side sheet from its ticks, one segment per environment
 * (environments that run another version are neutral), captioned with how many run it now.
 * `undefined` when the repository deploys nowhere.
 */
export function deployProgress(
  ticks: readonly Tick[],
): { segments: Segment[]; label: string } | undefined {
  if (!ticks.length) return undefined
  const segments = ticks.map((tick) => ({
    value: 1,
    tone: tick.tone === 'skipped' ? ('default' as const) : tick.tone,
    label: tick.label ?? '',
  }))
  const live = ticks.filter((tick) => tick.tone === 'success').length
  return {
    segments,
    label: `Live on ${live} of ${ticks.length} ${ticks.length === 1 ? 'environment' : 'environments'}`,
  }
}
