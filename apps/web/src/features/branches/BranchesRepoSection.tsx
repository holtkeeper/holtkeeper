import type { RepoRef } from '@holtkeeper/api'
import { useState } from 'react'

import { type BranchesSearch } from '../../lib/branches.ts'
import { patchSearch } from '../../lib/search-params.ts'
import { BranchesBody } from './BranchesBody.tsx'

/** The hub's Overview › Branches section: the Branches table narrowed to one repository, with its sheet. */
export function BranchesRepoSection({ repo }: { repo: RepoRef }) {
  const [search, setSearch] = useState<BranchesSearch>({})
  return (
    <BranchesBody
      repo={repo}
      search={search}
      update={(patch) => setSearch((prev) => patchSearch(prev, patch))}
    />
  )
}
