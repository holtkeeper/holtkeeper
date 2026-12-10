import type { RepoRef } from '@holtkeeper/api'
import { useState } from 'react'

import type { ReviewsSearch } from '../../lib/reviews.ts'
import { patchSearch } from '../../lib/search-params.ts'
import { ReviewsBody } from './ReviewsPage.tsx'

/** The hub's Reviews list: Holtkeeper's reviews of the repository, with the sheet. */
export function ReviewsRepoSection({ repo }: { repo: RepoRef }) {
  const [search, setSearch] = useState<ReviewsSearch>({})
  const update = (patch: Partial<ReviewsSearch>) => setSearch((prev) => patchSearch(prev, patch))
  return <ReviewsBody repo={repo} search={search} update={update} />
}
