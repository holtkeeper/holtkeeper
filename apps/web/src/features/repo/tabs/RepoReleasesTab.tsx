import type { RepoRef } from '@holtkeeper/api'
import { ListTree } from 'lucide-react'

import { repoKey } from '../../../lib/repo.ts'
import { LinkButton } from '../../../ui/index.ts'
import { NotificationSetup } from '../../releases/NotificationSetup.tsx'
import { ReleaseTimelineView } from '../../releases/ReleaseTimeline.tsx'

/** The hub's Releases tab: the repository's release timeline, read only, then what it announces. */
export function RepoReleasesTab({ repo }: { repo: RepoRef }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap gap-2">
        <LinkButton to="/releases" search={{ repo: repoKey(repo) }} variant="ghost" size="sm">
          <ListTree className="size-3.5" />
          Open in Releases
        </LinkButton>
      </div>
      <ReleaseTimelineView repo={repo} />
      <NotificationSetup repo={repo} />
    </div>
  )
}
