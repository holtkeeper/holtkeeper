import type { ActivityPeriod, RepoFilter } from '@holtkeeper/api'
import { Activity } from 'lucide-react'

import {
  ACTIVITY_PERIODS,
  activityFilter,
  parsePeriod,
  periodMonths,
  periodOf,
} from '../lib/repo-filter.ts'
import { Button } from './Button.tsx'
import { EmptyState } from './Feedback.tsx'
import { Tooltip } from './Misc.tsx'
import { Select } from './Select.tsx'
import { Segmented } from './Toggle.tsx'

const UNLINKED = 'Sign in with GitLab to filter by your activity'

const periodLabel = (period: ActivityPeriod) => `${periodMonths[period]} mo`

/**
 * The repository filter of list pages: *All* or *My activity*, and the period of the activity
 * (6, 3 or 1 months). Without a linked forge account the activity choices are disabled and say why.
 */
export function RepoFilterSwitch({
  value,
  onChange,
  linked,
}: {
  value: RepoFilter
  onChange: (filter: RepoFilter) => void
  linked: boolean
}) {
  const period = periodOf(value)
  const control = (
    <span className="inline-flex items-center gap-2">
      <Segmented
        aria-label="Repositories"
        options={[
          { id: 'all', label: 'All' },
          { id: 'activity', label: 'My activity' },
        ]}
        value={period ? 'activity' : 'all'}
        onChange={(next) => onChange(next === 'all' ? 'all' : activityFilter(period ?? '3m'))}
        isDisabled={!linked && !period}
      />
      {period ? (
        <Select
          aria-label="Activity period"
          className="w-24"
          options={ACTIVITY_PERIODS.map((each) => ({ id: each, label: periodLabel(each) }))}
          value={period}
          onChange={(next) => onChange(activityFilter(parsePeriod(next) ?? '3m'))}
        />
      ) : null}
    </span>
  )
  if (linked || period) return control
  return (
    <Tooltip content={UNLINKED}>
      <span tabIndex={0} className="inline-flex">
        {control}
      </span>
    </Tooltip>
  )
}

/** The empty state of a list under an activity filter that keeps nothing, with *Show all*. */
export function NoActivityState({
  period,
  onShowAll,
}: {
  period: ActivityPeriod
  onShowAll: () => void
}) {
  const months = periodMonths[period]
  return (
    <EmptyState
      icon={<Activity />}
      title={`No activity of yours in the last ${months === 1 ? 'month' : `${months} months`}`}
      description="My activity shows the repositories you pushed to, opened or reviewed merge requests in, or commented on."
      action={
        <Button size="sm" onPress={onShowAll}>
          Show all
        </Button>
      }
    />
  )
}
