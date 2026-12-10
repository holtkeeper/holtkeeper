import type { ActivityPeriod, ReviewScope } from '@holtkeeper/api'

import { ACTIVITY_PERIODS } from '../../lib/repo-filter.ts'
import { REVIEW_SCOPE_KEY, reviewScopeOf, reviewScopes } from '../../lib/reviews.ts'
import { SegmentedTabs, Select } from '../../ui/index.ts'
import { useRepoFilter } from '../shell/repo-filter.ts'

const storage = () => {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

const periodLabels: Record<ActivityPeriod, string> = {
  '1m': 'Last month',
  '3m': 'Last 3 months',
  '6m': 'Last 6 months',
}

/** The review scope and activity period of a Reviews page, and how to change them. */
export function useReviewScope(
  search: { scope?: ReviewScope; period?: ActivityPeriod },
  change: (patch: { scope?: ReviewScope; period?: ActivityPeriod }) => void,
) {
  const { linked } = useRepoFilter()
  const scope = reviewScopeOf(search.scope, storage()?.getItem(REVIEW_SCOPE_KEY) ?? null, linked)
  const period = search.period ?? '6m'
  const setScope = (next: ReviewScope) => {
    storage()?.setItem(REVIEW_SCOPE_KEY, next)
    change({ scope: next })
  }
  return { scope, period, setScope, setPeriod: (next: ActivityPeriod) => change({ period: next }) }
}

/** The header switch "My MRs / My repositories / All I can access", with the period of the second. */
export function ReviewScopeSwitch({ state }: { state: ReturnType<typeof useReviewScope> }) {
  return (
    <>
      <SegmentedTabs
        aria-label="Whose reviews"
        items={reviewScopes}
        selected={state.scope}
        onSelect={(id) => {
          const next = reviewScopes.find((scope) => scope.id === id)
          if (next) state.setScope(next.id)
        }}
      />
      {state.scope === 'active' ? (
        <Select
          aria-label="Activity period"
          options={ACTIVITY_PERIODS.map((id) => ({ id, label: periodLabels[id] }))}
          value={state.period}
          onChange={(id) => {
            const next = ACTIVITY_PERIODS.find((period) => period === id)
            if (next) state.setPeriod(next)
          }}
        />
      ) : null}
    </>
  )
}
