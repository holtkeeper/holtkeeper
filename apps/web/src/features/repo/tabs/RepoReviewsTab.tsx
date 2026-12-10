import type { RepoRef, RepoReviewSetup } from '@holtkeeper/api'

import { reviewStateTag } from '../../../lib/home.ts'
import { Panel, Tag } from '../../../ui/index.ts'
import { ReviewSetupCard } from '../../repos/ReviewSetupCard.tsx'
import { LiveReviews } from '../../reviews/LiveReviews.tsx'
import { ReviewsRepoSection } from '../../reviews/ReviewsRepoSection.tsx'

/**
 * The hub's Reviews tab: the automatic review setup (a checklist while it is incomplete), the
 * repository's live reviews, then its review list.
 */
export function RepoReviewsTab({
  repo,
  setup,
  configurable,
}: {
  repo: RepoRef
  setup: RepoReviewSetup | undefined
  configurable: boolean
}) {
  const tag = setup ? reviewStateTag[setup.state] : undefined
  return (
    <div className="flex flex-col gap-4">
      {setup && tag ? (
        <Panel
          variant="flush"
          title="Automatic review"
          actions={
            <Tag tone={tag.tone} dot>
              {tag.label}
            </Tag>
          }
        >
          {setup.missing.length ? (
            <ReviewSetupCard repo={repo} setup={setup} configurable={configurable} />
          ) : (
            <p className="text-xs text-muted">
              {setup.state === 'silent'
                ? (setup.offReason ?? 'Reviews run without posting comments.')
                : 'Every merge request is reviewed when it opens and when new commits arrive.'}
            </p>
          )}
        </Panel>
      ) : null}
      <LiveReviews repo={repo} />
      <ReviewsRepoSection repo={repo} />
    </div>
  )
}
