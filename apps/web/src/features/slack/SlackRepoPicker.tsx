import { patternMatches } from '@holtkeeper/api'
import { Check, Plus, X } from 'lucide-react'
import { useMemo, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useForgeRepositories, useForges, useRepos } from '../../api/queries.ts'
import { splitRepoPath } from '../../lib/repo.ts'
import { useDebounced } from '../../lib/use-debounced.ts'
import { SearchInput, Segmented, Tag } from '../../ui/index.ts'
import {
  buildSlackRepoCandidates,
  displaySelectedRepo,
  isCandidateSelected,
  selectVisibleCandidates,
  toggleSlackRepoCandidate,
  wildcardDraftOf,
} from './repo-picker.ts'

export function SlackRepoPicker({
  selected,
  onChange,
  canWrite,
}: {
  selected: readonly string[]
  onChange: (next: string[]) => void
  canWrite: boolean
}) {
  const reposQuery = useRepos()
  const forgesQuery = useForges(canWrite)
  const [chosenForge, setChosenForge] = useState<string | undefined>()
  const [search, setSearch] = useState('')

  const forgeIds = useMemo(() => {
    const ids = new Set<string>()
    for (const entry of forgesQuery.data?.entries ?? []) ids.add(entry.id)
    for (const item of reposQuery.data?.repos ?? []) ids.add(item.repo.forge)
    return [...ids].toSorted()
  }, [forgesQuery.data?.entries, reposQuery.data?.repos])

  const forgeIdSet = useMemo(() => new Set(forgeIds), [forgeIds])
  const activeForge = chosenForge && forgeIdSet.has(chosenForge) ? chosenForge : forgeIds[0]
  const singleForgeId = forgeIds.length === 1 ? forgeIds[0] : undefined
  const singleForge = singleForgeId !== undefined
  const debouncedSearch = useDebounced(search.trim(), 250)
  const forgeRepos = useForgeRepositories(canWrite ? activeForge : undefined, debouncedSearch)

  const selectedSet = useMemo(() => new Set(selected), [selected])
  const wildcardPatterns = useMemo(
    () => selected.filter((item) => item.includes('*') || item.includes('?')),
    [selected],
  )
  const trackedRefs = useMemo(
    () => (reposQuery.data?.repos ?? []).map((item) => item.repo),
    [reposQuery.data?.repos],
  )
  const candidates = useMemo(
    () =>
      buildSlackRepoCandidates({
        tracked: trackedRefs,
        ...(activeForge ? { forgeId: activeForge } : {}),
        ...(forgeRepos.data?.entries ? { forgeEntries: forgeRepos.data.entries } : {}),
        search,
      }),
    [trackedRefs, activeForge, forgeRepos.data?.entries, search],
  )
  const wildcardDraft = wildcardDraftOf(search, activeForge, selectedSet)
  const unselectedVisibleCount = candidates.filter(
    (candidate) => !isCandidateSelected(selectedSet, candidate, singleForge),
  ).length

  if (!canWrite) {
    return (
      <div className="flex flex-wrap gap-1">
        {selected.length ? (
          selected.map((item) => (
            <Tag key={item} mono>
              {displaySelectedRepo(item, singleForgeId)}
            </Tag>
          ))
        ) : (
          <span className="text-xs text-muted">No repositories selected.</span>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">Repositories</span>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted">{selected.length} selected</span>
          {selected.length > 0 ? (
            <button
              type="button"
              onClick={() => onChange([])}
              className="text-xs text-muted hover:text-foreground"
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>

      {selected.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-raise px-2 py-0.5 font-mono text-xs"
            >
              {displaySelectedRepo(item, singleForgeId)}
              <button
                type="button"
                aria-label={`Remove ${item}`}
                onClick={() => onChange(selected.filter((value) => value !== item))}
                className="rounded p-0.5 text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {forgeIds.length > 1 && activeForge ? (
        <Segmented
          size="sm"
          aria-label="Forge"
          options={forgeIds.map((id) => ({ id, label: id }))}
          value={activeForge}
          onChange={setChosenForge}
        />
      ) : null}

      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <SearchInput
            aria-label="Search repositories"
            placeholder="Search repositories or type group/*…"
            value={search}
            onChange={setSearch}
          />
        </div>
        {search.trim().length > 0 && candidates.length > 1 && unselectedVisibleCount > 0 ? (
          <button
            type="button"
            onClick={() => onChange(selectVisibleCandidates(selected, candidates, singleForge))}
            className="shrink-0 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs font-medium hover:bg-raise"
          >
            Select matching ({unselectedVisibleCount})
          </button>
        ) : null}
      </div>

      <div
        role="group"
        aria-label="Available repositories"
        className="max-h-56 overflow-y-auto rounded-xl border border-line py-1"
      >
        {wildcardDraft ? (
          <button
            type="button"
            onClick={() => {
              onChange([...selected, wildcardDraft])
              setSearch('')
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-raise"
          >
            <Plus className="size-3.5 shrink-0 text-accent" />
            <span>Add pattern</span>
            <span className="mono font-medium">
              {displaySelectedRepo(wildcardDraft, singleForgeId)}
            </span>
          </button>
        ) : null}

        {reposQuery.isPending && forgeRepos.isPending ? (
          <p className="px-3 py-2 text-xs text-muted">Loading repositories…</p>
        ) : candidates.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted">
            {forgeRepos.isError
              ? messageOf(forgeRepos.error)
              : search.trim()
                ? 'No matching repositories'
                : 'No repositories available'}
          </p>
        ) : (
          candidates.map((candidate) => {
            const isSelected = isCandidateSelected(selectedSet, candidate, singleForge)
            const coveredByPattern =
              !isSelected &&
              wildcardPatterns.some((pattern) =>
                patternMatches(pattern, candidate.forge, candidate.path),
              )
            const { namespace, name } = splitRepoPath(candidate.path)
            return (
              <button
                key={candidate.key}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onChange(toggleSlackRepoCandidate(selected, candidate, singleForge))}
                className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-raise ${isSelected ? 'bg-raise' : ''}`}
              >
                <span
                  aria-hidden
                  className={`flex size-4 shrink-0 items-center justify-center rounded border ${isSelected ? 'border-accent bg-accent text-white' : 'border-line bg-panel'}`}
                >
                  {isSelected ? <Check className="size-3" /> : null}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">
                  <span className="text-muted">{namespace}</span>
                  {name}
                </span>
                {coveredByPattern ? (
                  <span className="text-[11px] text-muted">covered</span>
                ) : !candidate.tracked ? (
                  <span className="text-[11px] text-dim">untracked</span>
                ) : null}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
