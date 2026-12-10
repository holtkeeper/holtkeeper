import type { RepoRef, RepoSummary } from '@holtkeeper/api'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { Copy, FolderGit2 } from 'lucide-react'

import { useRepoOverview, useRepoUpdates, useRepos } from '../../api/queries.ts'
import { cellTones } from '../../lib/home.ts'
import { hubSearch, pickTab, repoTabs, updatesBadge, visibleTabs } from '../../lib/repo-page.ts'
import {
  type RepoHubSearch,
  type RepoHubTab,
  parseRepoSplat,
  repoKey,
  repoSplat,
  splitRepoPath,
} from '../../lib/repo.ts'
import { Dot, EmptyState, notify, Page, SegmentedTabs } from '../../ui/index.ts'
import { useRunJob } from '../jobs/RunJobDialog.tsx'
import { RepoLibrariesTab } from '../repo/tabs/RepoLibrariesTab.tsx'
import { RepoOverviewTab } from '../repo/tabs/RepoOverviewTab.tsx'
import { RepoReleasesTab } from '../repo/tabs/RepoReleasesTab.tsx'
import { RepoReviewsTab } from '../repo/tabs/RepoReviewsTab.tsx'
import { RepoSecurityTab } from '../repo/tabs/RepoSecurityTab.tsx'
import { RepoSettingsTab } from '../repo/tabs/RepoSettingsTab.tsx'
import { AutoApproveTab } from '../review-rules/AutoApproveTab.tsx'
import { AutomaticReviewTab } from '../review-rules/AutomaticReviewTab.tsx'
import { CommitConventionsTab } from '../review-rules/CommitConventionsTab.tsx'
import { RulesTab } from '../review-rules/RulesTab.tsx'
import { RepoNotFound } from '../shell/NotFound.tsx'
import { useSession } from '../shell/session.ts'
import { RepoAvatarEditor } from './RepoAvatar.tsx'
import { RepoHealthStrip } from './RepoOverview.tsx'

/** The header's Updates tag; it opens the Updates area of the Settings tab. */
function UpdatesTag({ repo }: { repo: RepoRef }) {
  const updates = useRepoUpdates(repo)
  if (!updates.isSuccess) return null
  const badge = updatesBadge(updates.data)
  return (
    <Link
      to="/repos/$"
      params={{ _splat: repoSplat(repo) }}
      search={hubSearch('settings', 'updates')}
      aria-label={`Updates: ${badge.text}`}
      className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-line-strong bg-panel px-2.5 text-[12.5px] font-medium text-foreground no-underline hover:bg-raise"
    >
      <Dot tone={cellTones[badge.tone]} />
      Updates
      <span className="font-normal text-muted">{badge.text}</span>
    </Link>
  )
}

function Heading({
  repo,
  defaultBranch,
  writable,
}: {
  repo: RepoRef
  defaultBranch: string | undefined
  writable: boolean
}) {
  const { namespace, name } = splitRepoPath(repo.path)
  return (
    <span className="flex min-w-0 items-center gap-3">
      <RepoAvatarEditor repo={repo} writable={writable} />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="truncate text-[16px]">
          <span className="font-medium text-muted">{namespace}</span>
          {name}
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs font-normal">
          <span className="mono text-muted">{repo.forge}</span>
          {defaultBranch ? (
            <>
              <span className="text-dim">·</span>
              <span className="mono text-muted">{defaultBranch}</span>
            </>
          ) : null}
        </span>
      </span>
    </span>
  )
}

function Hub({
  repo,
  search,
  summary,
}: {
  repo: RepoRef
  search: RepoHubSearch
  summary: RepoSummary | undefined
}) {
  const { can } = useSession()
  const navigate = useNavigate({ from: '/repos/$' })
  const run = useRunJob({ repo })
  const canAnalyses = can('analyses:read')
  const query = useRepoOverview(repo, canAnalyses)
  const overview = canAnalyses ? query : undefined
  const tabs = visibleTabs(repoTabs, can)
  const tab = pickTab(tabs, search.tab)
  const go = (next: RepoHubTab, section?: string) =>
    void navigate({ search: hubSearch(next, section), replace: true })

  return (
    <Page
      crumbs={[
        {
          label: <span className="mono">{repo.path}</span>,
          link: { to: '/repos/$', params: { _splat: repoSplat(repo) } },
        },
        { label: tabs.find((entry) => entry.id === tab)?.label ?? 'Repository' },
      ]}
      tabs={false}
      title={
        <Heading
          repo={repo}
          defaultBranch={overview?.data?.defaultBranch}
          writable={can('settings:write')}
        />
      }
      actions={can('settings:read') ? <UpdatesTag repo={repo} /> : null}
      more={[
        {
          label: 'Copy path',
          icon: Copy,
          onAction: () =>
            void navigator.clipboard
              .writeText(repo.path)
              .then(() => notify.success('Copied', repo.path)),
        },
      ]}
      {...(run.action ? { primary: run.action } : {})}
    >
      <div className="-mx-4 -mt-4 flex flex-col">
        {tabs.length ? (
          <div className="border-b border-line px-3.5 py-2.5">
            <SegmentedTabs
              aria-label="Repository sections"
              items={tabs.map(({ id, label }) => ({
                id,
                label,
                link: {
                  to: '/repos/$',
                  params: { _splat: repoSplat(repo) },
                  search: hubSearch(id),
                },
              }))}
              {...(tab ? { selected: tab } : {})}
            />
          </div>
        ) : null}
        {overview ? <RepoHealthStrip overview={overview.data} /> : null}
      </div>
      {tab === 'overview' && overview ? (
        <RepoOverviewTab repo={repo} overview={overview} section={search.section} />
      ) : null}
      {tab === 'security' ? (
        <RepoSecurityTab
          repo={repo}
          section={search.section}
          onSection={(section) => go('security', section)}
        />
      ) : null}
      {tab === 'libraries' ? (
        <RepoLibrariesTab
          repo={repo}
          section={search.section}
          onSection={(section) => go('libraries', section)}
        />
      ) : null}
      {tab === 'reviews' ? (
        <RepoReviewsTab
          repo={repo}
          setup={summary?.review ?? overview?.data?.review}
          configurable={summary?.configurable === true}
        />
      ) : null}
      {tab === 'releases' ? <RepoReleasesTab repo={repo} /> : null}
      {tab === 'rules' ? (
        <RulesTab repo={repo} section={search.section} line={search.line} />
      ) : null}
      {tab === 'automatic-review' ? (
        <AutomaticReviewTab
          repo={repo}
          bot={(summary?.review ?? overview?.data?.review)?.botUsername}
        />
      ) : null}
      {tab === 'auto-approve' ? <AutoApproveTab repo={repo} /> : null}
      {tab === 'commits' ? <CommitConventionsTab repo={repo} /> : null}
      {tab === 'settings' ? (
        <RepoSettingsTab repo={repo} {...(search.section ? { section: search.section } : {})} />
      ) : null}
      {run.dialog}
    </Page>
  )
}

/**
 * The repository hub: header with avatar, path, forge, default branch and the Updates tag,
 * the health strip, then the tabs Overview, Reviews, Rules, Automatic review, Auto-approve,
 * Commit conventions, Security, Libraries, Releases and Settings as the `tab`, `section`, `file`,
 * `ref` and `line` search parameters choose. The overview behind
 * the strip and the Overview tab is read only with `analyses:read`.
 */
export function RepoPage() {
  const { _splat } = useParams({ from: '/app/repos/$' })
  const search = useSearch({ from: '/app/repos/$' })
  const repos = useRepos()
  const repo = parseRepoSplat(_splat)

  if (!repo)
    return (
      <Page crumbs={[{ label: 'Repository' }]} title="Repository" tabs={false}>
        <EmptyState icon={<FolderGit2 />} title="No repository chosen" />
      </Page>
    )

  const summary = repos.data?.repos.find((r) => repoKey(r.repo) === repoKey(repo))
  if (repos.isSuccess && !summary) return <RepoNotFound repo={repoKey(repo)} />
  return <Hub key={repoKey(repo)} repo={repo} search={search} summary={summary} />
}
