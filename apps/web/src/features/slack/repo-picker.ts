import { type RepoRef, patternMatches } from '@holtkeeper/api'

import { repoKey } from '../../lib/repo.ts'
import { validateRepoPattern } from '../../lib/scope.ts'

export interface SlackRepoCandidate {
  key: string
  forge: string
  path: string
  tracked: boolean
}

export function buildSlackRepoCandidates(options: {
  tracked: readonly RepoRef[]
  forgeId?: string
  forgeEntries?: readonly { path: string }[]
  search: string
}): SlackRepoCandidate[] {
  const candidates = new Map<string, SlackRepoCandidate>()
  for (const ref of options.tracked) {
    if (options.forgeId && ref.forge !== options.forgeId) continue
    const key = repoKey(ref)
    candidates.set(key, { key, forge: ref.forge, path: ref.path, tracked: true })
  }
  if (options.forgeId && options.forgeEntries) {
    for (const entry of options.forgeEntries) {
      const ref: RepoRef = { forge: options.forgeId, path: entry.path }
      const key = repoKey(ref)
      if (!candidates.has(key)) {
        candidates.set(key, { key, forge: ref.forge, path: ref.path, tracked: false })
      }
    }
  }
  const trimmed = options.search.trim()
  const query = trimmed.toLowerCase()
  const isGlob = query.includes('*') || query.includes('?')
  return [...candidates.values()]
    .filter((item) => {
      if (!query) return true
      if (isGlob && patternMatches(trimmed, item.forge, item.path)) return true
      return item.path.toLowerCase().includes(query) || item.key.toLowerCase().includes(query)
    })
    .toSorted((a, b) => a.path.localeCompare(b.path) || a.forge.localeCompare(b.forge))
}

export const isCandidateSelected = (
  selectedSet: ReadonlySet<string>,
  candidate: SlackRepoCandidate,
  singleForge: boolean,
): boolean => selectedSet.has(candidate.key) || (singleForge && selectedSet.has(candidate.path))

export function toggleSlackRepoCandidate(
  selected: readonly string[],
  candidate: SlackRepoCandidate,
  singleForge: boolean,
): string[] {
  const selectedSet = new Set(selected)
  if (isCandidateSelected(selectedSet, candidate, singleForge)) {
    return selected.filter(
      (item) => item !== candidate.key && !(singleForge && item === candidate.path),
    )
  }
  return [...selected, candidate.key]
}

export function selectVisibleCandidates(
  selected: readonly string[],
  visible: readonly SlackRepoCandidate[],
  singleForge: boolean,
): string[] {
  const selectedSet = new Set(selected)
  const next = [...selected]
  for (const candidate of visible) {
    if (!isCandidateSelected(selectedSet, candidate, singleForge)) {
      next.push(candidate.key)
      selectedSet.add(candidate.key)
    }
  }
  return next
}

export function wildcardDraftOf(
  search: string,
  activeForge: string | undefined,
  selectedSet: ReadonlySet<string>,
): string | undefined {
  const trimmed = search.trim()
  if (!trimmed.includes('*') && !trimmed.includes('?')) return undefined
  const candidate = !trimmed.includes(':') && activeForge ? `${activeForge}:${trimmed}` : trimmed
  if (validateRepoPattern(candidate) !== undefined) return undefined
  if (selectedSet.has(candidate) || selectedSet.has(trimmed)) return undefined
  return candidate
}

export const displaySelectedRepo = (value: string, singleForgeId: string | undefined): string =>
  singleForgeId && value.startsWith(`${singleForgeId}:`)
    ? value.slice(singleForgeId.length + 1)
    : value
