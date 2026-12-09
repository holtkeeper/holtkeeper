import type { ReleaseRepoView, RepoRef } from '@holtkeeper/api'
import { Link, Navigate, useRouter, useSearch } from '@tanstack/react-router'
import { FolderGit2, GitCompare, RefreshCw } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useReleaseOverview, useReleaseRefresh, useReleaseRepo } from '../../api/queries.ts'
import { byState } from '../../lib/release-overview.ts'
import { flowSummary } from '../../lib/release-timeline.ts'
import { parseRepoKey, repoKey, repoSplat } from '../../lib/repo.ts'
import {
  EmptyState,
  ErrorState,
  LinkButton,
  Notice,
  Page,
  Placeholder,
  notify,
} from '../../ui/index.ts'
import { EnvironmentsPanel } from './DeployStrip.tsx'
import { NextCard } from './NextCard.tsx'
import { ReleaseLinks, ReleaseRepoSwitch, StageTag } from './parts.tsx'
import { VersionList } from './VersionList.tsx'

function Body({ repo, data, query }: { repo: RepoRef; data: ReleaseRepoView; query: string }) {
  return (
    <>
      {!data.settings.enabled ? (
        <Notice title="Releases are off for this repository">
          It is left out of the overview and not refreshed on forge events.{' '}
          {data.can.configure ? (
            <Link to="/releases/setup" search={{ repo: repoKey(repo) }} className="underline">
              Set up its flow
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

/**
 * Releases › Timeline for the repository in `?repo=` (without one it opens the first repository of
 * the Overview, most urgent first): a repository switch over the repositories with releases on, a
 * search field over the versions, Configure (to the flow setup, with `settings:write`) and the
 * timeline itself.
 */
export function ReleaseTimelinePage() {
  const search = useSearch({ strict: false })
  const router = useRouter()
  const repo = parseRepoKey(search.repo)
  const view = useReleaseRepo(repo)
  const overview = useReleaseOverview()
  const refresh = useReleaseRefresh()
  const [query, setQuery] = useState('')
  const data = view.data
  const first = overview.data ? byState(overview.data.cards)[0] : undefined
  if (!repo && first)
    return <Navigate to="/releases/timeline" search={{ repo: repoKey(first.repo) }} replace />

  return (
    <Page
      crumbs={[
        { label: 'Timeline', link: { to: '/releases/timeline' } },
        ...(repo ? [{ label: repo.path }] : []),
      ]}
      actions={<ReleaseRepoSwitch repo={repo} to="/releases/timeline" />}
      {...(repo
        ? {
            search: {
              value: query,
              onChange: setQuery,
              'aria-label': 'Find a version',
              placeholder: 'Find a version or task key',
            },
          }
        : {})}
      {...(repo && data?.can.configure
        ? { configure: { link: { to: '/releases/setup', search: { repo: repoKey(repo) } } } }
        : {})}
      more={[
        {
          label: 'Read the forge again',
          icon: RefreshCw,
          isDisabled: refresh.isPending,
          onAction: () =>
            refresh.mutate(undefined, {
              onError: (error) => notify.error('Not refreshed', messageOf(error)),
            }),
        },
        ...(repo
          ? [
              {
                label: 'Open repository',
                icon: FolderGit2,
                href: router.buildLocation({ to: '/repos/$', params: { _splat: repoSplat(repo) } })
                  .href,
              },
            ]
          : []),
      ]}
    >
      {!repo ? (
        <EmptyState
          title="No repository"
          description={
            <>
              Pick one above or open it from the <Link to="/releases">Overview</Link>.
            </>
          }
        />
      ) : view.isPending ? (
        <Loading />
      ) : view.isError ? (
        <ErrorState error={view.error} />
      ) : data ? (
        <Body repo={repo} data={data} query={query} />
      ) : null}
    </Page>
  )
}
