import type { RepoRef } from '@holtkeeper/api'

import { type QualitySection, pickTab, qualitySections } from '../../../lib/repo-page.ts'
import { Segmented } from '../../../ui/index.ts'
import { BranchesRepoSection } from '../../branches/BranchesRepoSection.tsx'
import { ReviewsRepoSection } from '../../reviews/ReviewsRepoSection.tsx'

/**
 * The hub's Quality tab, one area at a time (`section`), each the area's own repository section.
 */
export function RepoQualityTab({
  repo,
  section,
  onSection,
}: {
  repo: RepoRef
  section: string | undefined
  onSection: (section: QualitySection) => void
}) {
  const current = pickTab(qualitySections, section) ?? 'branches'
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        aria-label="Quality areas"
        options={qualitySections.map(({ id, label }) => ({ id, label }))}
        value={current}
        onChange={onSection}
      />
      {current === 'branches' ? <BranchesRepoSection repo={repo} /> : null}
      {current === 'reviews' ? <ReviewsRepoSection repo={repo} /> : null}
    </div>
  )
}
