import type { RepoRef } from '@holtkeeper/api'
import { ArrowRight } from 'lucide-react'

import { pickTab, securitySections, visibleTabs } from '../../../lib/repo-page.ts'
import { repoKey } from '../../../lib/repo.ts'
import { LinkButton, Segmented } from '../../../ui/index.ts'
import { RepoLicenses } from '../../licenses/LicensesPage.tsx'
import { RepoSecurity } from '../../security/SecurityPage.tsx'
import { useSession } from '../../shell/session.ts'

type Section = (typeof securitySections)[number]['id']

/**
 * The hub's Security tab: Vulnerabilities or Licenses (`section`), each the Security page's body
 * narrowed to the repository, with a link to that page.
 */
export function RepoSecurityTab({
  repo,
  section,
  onSection,
}: {
  repo: RepoRef
  section: string | undefined
  onSection: (section: Section) => void
}) {
  const { can } = useSession()
  const sections = visibleTabs(securitySections, can)
  const current = pickTab(sections, section)
  if (!current) return null
  const key = repoKey(repo)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          aria-label="Security areas"
          options={sections.map(({ id, label }) => ({ id, label }))}
          value={current}
          onChange={onSection}
        />
        {current === 'vulnerabilities' ? (
          <LinkButton to="/security" search={{ repo: key }} variant="ghost" size="sm">
            Open in Security
            <ArrowRight className="size-3.5" />
          </LinkButton>
        ) : (
          <LinkButton to="/security/licenses" search={{ repo: key }} variant="ghost" size="sm">
            Open in Security › Licenses
            <ArrowRight className="size-3.5" />
          </LinkButton>
        )}
      </div>
      {current === 'vulnerabilities' ? <RepoSecurity repo={repo} /> : <RepoLicenses repo={repo} />}
    </div>
  )
}
