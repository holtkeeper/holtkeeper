import type { RepoSummary } from '@holtkeeper/api'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { FolderGit2, History, Plus } from 'lucide-react'
import { useState } from 'react'

import { useRepos } from '../../api/queries.ts'
import { worstFirst } from '../../lib/home.ts'
import { repoKey } from '../../lib/repo.ts'
import { type ReposSearch, repoGroups } from '../../lib/repos.ts'
import {
  Button,
  Count,
  EmptyState,
  ErrorState,
  NoActivityState,
  Page,
  Placeholder,
  Segmented,
} from '../../ui/index.ts'
import { copyLinkItem } from '../shell/copy-link.ts'
import { useRepoFilter } from '../shell/repo-filter.ts'
import { useSession } from '../shell/session.ts'
import { AddRepoDialog } from './AddRepoDialog.tsx'
import { RepoCard } from './RepoCard.tsx'

function CardList({ repos, label }: { repos: readonly RepoSummary[]; label: string }) {
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col gap-2 p-0">
      {repos.map((summary) => (
        <RepoCard key={repoKey(summary.repo)} summary={summary} />
      ))}
    </ul>
  )
}

/**
 * Every fleet repository as a wide card, worst first (or by the viewer's activity under an
 * activity filter), with the repositories whose automatic review is not set up in a group of
 * their own at the bottom. `q` filters by path; `setup=missing` shows only that group.
 */
export function ReposPage() {
  const { can, canGlobal } = useSession()
  const repos = useRepos()
  const search = useSearch({ from: '/app/repos/' })
  const navigate = useNavigate()
  const setSearch = (next: ReposSearch) =>
    void navigate({ to: '/repos', search: next, replace: true })
  const [adding, setAdding] = useState(false)
  const repoFilter = useRepoFilter()
  const all = repos.data?.repos ?? []
  const order = (list: readonly RepoSummary[]) =>
    repoFilter.period
      ? repoFilter.apply(list, (summary) => repoKey(summary.repo))
      : worstFirst(list)
  const groups = repoGroups(all, search, order)
  const canAdd = canGlobal('settings:write')
  const filtered = Boolean(search.q || search.setup)
  const empty = !groups.main.length && !groups.setup.length

  return (
    <Page
      crumbs={[{ label: 'Repositories' }]}
      title="Repos"
      repoFilter={{
        value: repoFilter.filter,
        onChange: repoFilter.setFilter,
        linked: repoFilter.linked,
      }}
      search={{
        value: search.q ?? '',
        onChange: (q) => setSearch({ ...search, ...(q ? { q } : { q: undefined }) }),
        'aria-label': 'Filter repositories',
        placeholder: 'Filter by path',
      }}
      filters={
        <Segmented
          aria-label="Review setup"
          options={[
            { id: 'all', label: 'All' },
            { id: 'missing', label: 'Not set up' },
          ]}
          value={search.setup ?? 'all'}
          onChange={(id) =>
            setSearch({ ...search, setup: id === 'missing' ? 'missing' : undefined })
          }
        />
      }
      {...(canGlobal('settings:read') && {
        configure: { link: { to: '/settings/$section', params: { section: 'analyzers' } } },
      })}
      more={[
        copyLinkItem,
        ...(can('analyses:read') ? [{ label: 'Show runs', icon: History, href: '/ops/runs' }] : []),
      ]}
      {...(canAdd
        ? { primary: { label: 'Add repository', icon: Plus, onPress: () => setAdding(true) } }
        : {})}
    >
      {repos.isPending || !repoFilter.ready ? (
        <Placeholder className="h-64" />
      ) : repos.isError ? (
        <ErrorState error={repos.error} />
      ) : empty && repoFilter.period && !filtered ? (
        <NoActivityState period={repoFilter.period} onShowAll={() => repoFilter.setFilter('all')} />
      ) : empty ? (
        <EmptyState
          icon={<FolderGit2 />}
          title={filtered ? 'No repository matches' : 'No repositories'}
          {...(!filtered && canAdd
            ? {
                action: (
                  <Button variant="primary" onPress={() => setAdding(true)}>
                    Add repository
                  </Button>
                ),
              }
            : {})}
        />
      ) : (
        <div className="flex flex-col gap-5">
          {groups.main.length ? <CardList repos={groups.main} label="Repositories" /> : null}
          {groups.setup.length ? (
            <section aria-labelledby="repos-setup" className="flex flex-col gap-2">
              <h2 id="repos-setup" className="flex items-center gap-2 text-[13px] font-semibold">
                Automatic review not set up
                <Count>{groups.setup.length}</Count>
              </h2>
              <CardList repos={groups.setup} label="Automatic review not set up" />
            </section>
          ) : null}
        </div>
      )}
      {adding ? <AddRepoDialog onClose={() => setAdding(false)} /> : null}
    </Page>
  )
}
