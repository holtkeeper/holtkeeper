import type { ReleaseRepoView, RepoRef } from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { GitCompare } from 'lucide-react'

import { useReleaseRepo } from '../../api/queries.ts'
import { flowSummary } from '../../lib/release-timeline.ts'
import { repoKey, repoSplat } from '../../lib/repo.ts'
import { ErrorState, LinkButton, Notice, Placeholder } from '../../ui/index.ts'
import { EnvironmentsPanel } from './DeployStrip.tsx'
import { NextCard } from './NextCard.tsx'
import { ReleaseLinks, StageTag } from './parts.tsx'
import { VersionList } from './VersionList.tsx'

function Body({ repo, data, query }: { repo: RepoRef; data: ReleaseRepoView; query: string }) {
  return (
    <>
      {!data.settings.enabled ? (
        <Notice title="Releases are off for this repository">
          It is left out of the overview and not refreshed on forge events.{' '}
          {data.can.configure ? (
            <Link
              to="/repos/$"
              params={{ _splat: repoSplat(repo) }}
              search={{ tab: 'releases' }}
              className="underline"
            >
              Set up what it announces
            </Link>
          ) : null}
        </Notice>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <StageTag row={data.row} />
        <span className="text-xs text-muted">{flowSummary(data)}</span>
        <span className="flex-1" />
        <ReleaseLinks links={data.links} />
        <LinkButton
          to="/releases/compare"
          search={{ repo: repoKey(repo) }}
          variant="ghost"
          size="sm"
        >
          <GitCompare className="size-3.5" />
          Compare versions
        </LinkButton>
      </div>
      <NextCard view={data} />
      <EnvironmentsPanel view={data} />
      <VersionList repo={repo} view={data} query={query} />
    </>
  )
}

function Loading() {
  return (
    <div className="flex flex-col gap-3">
      <Placeholder className="h-48" />
      <Placeholder className="h-32" />
    </div>
  )
}

/**
 * One repository's release timeline, loading itself, read only: its stage and flow, the next
 * release as Holtkeeper reads it, the environments of the latest version and the versions table. `query`
 * narrows the versions table by tag, commit or task key.
 */
export function ReleaseTimelineView({ repo, query = '' }: { repo: RepoRef; query?: string }) {
  const view = useReleaseRepo(repo)
  if (view.isPending) return <Loading />
  if (view.isError) return <ErrorState error={view.error} />
  return (
    <div className="flex flex-col gap-5">
      <Body repo={repo} data={view.data} query={query} />
    </div>
  )
}
