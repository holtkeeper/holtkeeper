import type { RepoRef } from '@holtkeeper/api'
import { ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'

import { librariesSections, pickTab, visibleTabs } from '../../../lib/repo-page.ts'
import { repoKey } from '../../../lib/repo.ts'
import { LinkButton, Segmented } from '../../../ui/index.ts'
import { RepoLibraries } from '../../libraries/LibrariesPage.tsx'
import { RepoPublicApi } from '../../public-api/PublicApiPage.tsx'
import { useSession } from '../../shell/session.ts'
import { RepoStack } from '../../stack/StackPage.tsx'

type Section = (typeof librariesSections)[number]['id']

const bodies: Record<Section, (props: { repo: RepoRef }) => ReactNode> = {
  libraries: RepoLibraries,
  stack: RepoStack,
  'public-api': RepoPublicApi,
}

function PageLink({ section, repo }: { section: Section; repo: RepoRef }) {
  const link =
    section === 'stack'
      ? ({ to: '/libraries/stack' } as const)
      : section === 'libraries'
        ? ({ to: '/libraries', search: { repo: repoKey(repo) } } as const)
        : ({ to: '/libraries/public-api', search: { repo: repoKey(repo) } } as const)
  return (
    <LinkButton {...link} variant="ghost" size="sm">
      Open in Libraries
      <ArrowRight className="size-3.5" />
    </LinkButton>
  )
}

/**
 * The hub's Libraries tab: Libraries, Stack or Public API (`section`), each the Libraries page's
 * body narrowed to the repository, with a link to that page.
 */
export function RepoLibrariesTab({
  repo,
  section,
  onSection,
}: {
  repo: RepoRef
  section: string | undefined
  onSection: (section: Section) => void
}) {
  const { can } = useSession()
  const sections = visibleTabs(librariesSections, can)
  const current = pickTab(sections, section)
  if (!current) return null
  const Current = bodies[current]
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          aria-label="Libraries areas"
          options={sections.map(({ id, label }) => ({ id, label }))}
          value={current}
          onChange={onSection}
        />
        <PageLink section={current} repo={repo} />
      </div>
      <Current key={current} repo={repo} />
    </div>
  )
}
