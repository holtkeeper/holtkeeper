import {
  type Scope,
  hasWildcard,
  scopeCoversRepo,
  scopeSpecificity,
  scopeWithin,
  splitPattern,
} from '@holtkeeper/access'
import type { RepoRef } from '@holtkeeper/forge'
import type { SettingEntry } from '@holtkeeper/store'

import type { MergeRequestReview } from './definitions.ts'
import { resolveMergeRequestReview } from './merge-request-review.ts'

/** What one planned change did to a stored entry. */
export interface ReviewModeMigrationNote {
  id: string
  key: string
  scope: Scope
  action:
    | 'converted'
    | 'merged'
    | 'dropped-expired'
    | 'dropped-lift'
    | 'dropped-overridden'
    | 'tightened'
    | 'pinned'
    | 'until-lost'
    | 'skipped-invalid'
  detail?: string
}

/** The changes `planReviewModeMigration` asks for. */
export interface ReviewModeMigration {
  /** `mergeRequests.review` entries to write; ids are reused from the entries they replace. */
  puts: SettingEntry[]
  /** Ids of entries to delete. */
  removes: string[]
  notes: ReviewModeMigrationNote[]
}

/** The `updatedBy` of entries the migration writes. */
export const REVIEW_MODE_MIGRATION_ACTOR = 'system:migration'

const REVIEW = 'mergeRequests.review'
const FREEZE = 'repo.freeze'
const READ_ONLY = 'repo.readOnly'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const scopeKey = (scope: Scope) =>
  scope.all ? '*all*' : [...(scope.repos ?? [])].toSorted().join('\n')

const reasonOf = (value: Record<string, unknown>) =>
  typeof value.reason === 'string' && value.reason.trim() ? value.reason.trim() : undefined

interface Candidate {
  entry: SettingEntry
  value: MergeRequestReview
  lift?: boolean
}

const strictness = (value: MergeRequestReview) =>
  value.mode === 'automatic' ? 0 : value.offer ? 1 : 2

const newestFirst = (a: SettingEntry, b: SettingEntry) =>
  b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)

const parseReview = (value: unknown): MergeRequestReview => {
  const record = isRecord(value) ? value : {}
  const reason = reasonOf(record)
  return record.mode === 'requested'
    ? { mode: 'requested', offer: record.offer !== false, ...(reason && { reason }) }
    : { mode: 'automatic', ...(reason && { reason }) }
}

const isActive = (value: Record<string, unknown>, now: Date) =>
  typeof value.until !== 'string' || Date.parse(value.until) > now.getTime()

const plainReview = (resolved: ReturnType<typeof resolveMergeRequestReview>): MergeRequestReview =>
  resolved.mode === 'requested'
    ? {
        mode: 'requested',
        offer: resolved.offer,
        ...(resolved.reason && { reason: resolved.reason }),
      }
    : { mode: 'automatic', ...(resolved.reason && { reason: resolved.reason }) }

/** The repository an exact one-pattern scope names; `undefined` for globs and wider scopes. */
const exactRepoOf = (scope: Scope): { repo: RepoRef; pattern: string } | undefined => {
  const [pattern, ...more] = scope.repos ?? []
  if (scope.all || !pattern || more.length) return undefined
  const split = splitPattern(pattern)
  return hasWildcard(split.glob)
    ? undefined
    : { repo: { forge: split.forge ?? '', path: split.glob }, pattern }
}

/**
 * How `repo` was treated before the migration: frozen by the most specific `repo.freeze` entry in
 * force (the newest among equally specific ones) means requested without an offer, else its
 * `mergeRequests.review` value, a `silent` one read as requested without an offer.
 */
function formerReview(
  entries: readonly SettingEntry[],
  repo: RepoRef,
  now: Date,
): MergeRequestReview {
  const [freeze] = entries
    .filter(
      (entry) =>
        entry.key === FREEZE &&
        !entry.secret &&
        isRecord(entry.value) &&
        isActive(entry.value, now) &&
        scopeCoversRepo(entry.scope, repo),
    )
    .toSorted(
      (a, b) =>
        scopeSpecificity(b.scope) - scopeSpecificity(a.scope) ||
        b.updatedAt.localeCompare(a.updatedAt),
    )
  if (freeze && isRecord(freeze.value) && freeze.value.frozen !== false) {
    const reason = reasonOf(freeze.value)
    return { mode: 'requested', offer: false, ...(reason && { reason }) }
  }
  return plainReview(resolveMergeRequestReview(entries, repo))
}

/**
 * Plans moving the retired read-only and silent settings into `mergeRequests.review`: a `silent`
 * review entry, a `repo.freeze` entry that freezes and a `repo.readOnly: true` entry each become
 * `requested` without an offer at the same scope, keeping the reason. Of `repo.freeze` entries at
 * one scope only the newest counts, as it did before. A lift (`frozen: false`) becomes the review
 * value that applied without the freeze (for a lift naming one repository; `automatic` for wider
 * ones) only when nothing else is left at its exact scope. Entries of one scope merge into one, the
 * strictest value winning (no offer, then offer, then automatic), keeping the id of the existing
 * review entry and the newest `updatedAt`. A review entry narrower than a freeze that covered it
 * becomes requested without an offer too (`tightened`). Then every repository of `repos` and every
 * repository an entry names exactly is checked: where the plan would treat it less strictly than
 * before, its exact entry gets the former value (`tightened`) or a new exact entry is added
 * (`pinned`). Expired entries are dropped; a future `until` cannot be kept and is noted. Secret or
 * unreadable entries are left alone. Pure; a plan over its own result is empty.
 */
export function planReviewModeMigration(
  entries: readonly SettingEntry[],
  now: Date,
  repos: readonly RepoRef[] = [],
): ReviewModeMigration {
  const notes: ReviewModeMigrationNote[] = []
  const removes: string[] = []
  const puts: SettingEntry[] = []
  const note = (entry: SettingEntry, action: ReviewModeMigrationNote['action'], detail?: string) =>
    notes.push({
      id: entry.id,
      key: entry.key,
      scope: entry.scope,
      action,
      ...(detail && { detail }),
    })

  const candidates: Candidate[] = []
  const existing: SettingEntry[] = []
  const freezes: Candidate[] = []
  for (const entry of entries) {
    if (entry.key !== REVIEW && entry.key !== FREEZE && entry.key !== READ_ONLY) continue
    if (entry.key === REVIEW) {
      if (entry.secret || !isRecord(entry.value)) continue
      if (entry.value.mode !== 'silent') {
        existing.push(entry)
        continue
      }
      const reason = reasonOf(entry.value)
      candidates.push({
        entry,
        value: { mode: 'requested', offer: false, ...(reason && { reason }) },
      })
      continue
    }
    if (entry.key === READ_ONLY) {
      if (entry.secret) {
        note(entry, 'skipped-invalid')
        continue
      }
      if (entry.value === true)
        candidates.push({ entry, value: { mode: 'requested', offer: false } })
      continue
    }
    if (entry.secret || !isRecord(entry.value)) {
      note(entry, 'skipped-invalid')
      continue
    }
    const value = entry.value
    if (value.until !== undefined) {
      const text = typeof value.until === 'string' ? value.until : undefined
      const until = text === undefined ? Number.NaN : Date.parse(text)
      if (text === undefined || Number.isNaN(until)) {
        note(entry, 'skipped-invalid')
        continue
      }
      if (until <= now.getTime()) {
        removes.push(entry.id)
        note(entry, 'dropped-expired', text)
        continue
      }
      note(entry, 'until-lost', text)
    }
    const reason = reasonOf(value)
    freezes.push(
      value.frozen === false
        ? { entry, value: { mode: 'automatic', ...(reason && { reason }) }, lift: true }
        : { entry, value: { mode: 'requested', offer: false, ...(reason && { reason }) } },
    )
  }

  const newestFreeze = new Map<string, SettingEntry>()
  for (const freeze of freezes) {
    const key = scopeKey(freeze.entry.scope)
    const known = newestFreeze.get(key)
    if (!known || newestFirst(freeze.entry, known) < 0) newestFreeze.set(key, freeze.entry)
  }
  const sourceReviews = [
    ...existing,
    ...candidates.flatMap((candidate) => (candidate.entry.key === REVIEW ? [candidate.entry] : [])),
  ]
  for (const freeze of freezes) {
    const newest = newestFreeze.get(scopeKey(freeze.entry.scope))
    const newestIsLift = freezes.some((item) => item.lift && item.entry.id === newest?.id)
    if (newest && !freeze.lift && newestIsLift) {
      removes.push(freeze.entry.id)
      note(freeze.entry, 'dropped-overridden', newest.id)
      continue
    }
    if (freeze.lift) {
      const exact = exactRepoOf(freeze.entry.scope)
      if (exact) {
        const before = plainReview(resolveMergeRequestReview(sourceReviews, exact.repo))
        const reason = freeze.value.reason ?? before.reason
        freeze.value =
          before.mode === 'requested'
            ? { mode: 'requested', offer: before.offer, ...(reason && { reason }) }
            : { mode: 'automatic', ...(reason && { reason }) }
      }
    }
    candidates.push(freeze)
  }

  const groups = new Map<
    string,
    { existing: SettingEntry[]; strict: Candidate[]; lifts: Candidate[] }
  >()
  const groupOf = (scope: Scope) => {
    const key = scopeKey(scope)
    let group = groups.get(key)
    if (!group) {
      group = { existing: [], strict: [], lifts: [] }
      groups.set(key, group)
    }
    return group
  }
  for (const entry of existing) groupOf(entry.scope).existing.push(entry)
  for (const candidate of candidates)
    (candidate.lift
      ? groupOf(candidate.entry.scope).lifts
      : groupOf(candidate.entry.scope).strict
    ).push(candidate)

  const fromLift = new Set<string>()
  const frozenScopes: { scope: Scope; id: string; reason?: string }[] = []
  for (const group of groups.values()) {
    const [kept] = group.existing.toSorted(newestFirst)
    if (!group.strict.length) {
      if (!group.lifts.length) continue
      const lifts = group.lifts.map((lift) => lift.entry).toSorted(newestFirst)
      if (kept) {
        for (const lift of lifts) {
          removes.push(lift.id)
          note(lift, 'dropped-lift')
        }
        continue
      }
      const [winner, ...others] = group.lifts.toSorted((a, b) => newestFirst(a.entry, b.entry))
      if (!winner) continue
      puts.push({
        ...winner.entry,
        key: REVIEW,
        value: winner.value,
        updatedBy: REVIEW_MODE_MIGRATION_ACTOR,
      })
      fromLift.add(winner.entry.id)
      note(winner.entry, 'converted')
      for (const other of others) {
        removes.push(other.entry.id)
        note(other.entry, 'dropped-lift')
      }
      continue
    }
    const frozen = group.strict.find((member) => member.entry.key === FREEZE)
    if (frozen)
      frozenScopes.push({
        scope: frozen.entry.scope,
        id: frozen.entry.id,
        ...(frozen.value.reason && { reason: frozen.value.reason }),
      })
    const members: Candidate[] = [
      ...group.strict,
      ...(kept ? [{ entry: kept, value: parseReview(kept.value) }] : []),
    ]
    const top = Math.max(...members.map((member) => strictness(member.value)))
    const strictest = members
      .filter((member) => strictness(member.value) === top)
      .toSorted((a, b) => newestFirst(a.entry, b.entry))
    const reason =
      strictest.map((member) => member.value.reason).find((item) => item) ??
      (kept && parseReview(kept.value).reason)
    const base = strictest[0]?.value ?? { mode: 'automatic' as const }
    const value: MergeRequestReview =
      base.mode === 'requested'
        ? { mode: 'requested', offer: base.offer, ...(reason && { reason }) }
        : { mode: 'automatic', ...(reason && { reason }) }
    const winner = kept ?? group.strict.map((candidate) => candidate.entry).toSorted(newestFirst)[0]
    if (!winner) continue
    const updatedAt =
      members
        .map((member) => member.entry.updatedAt)
        .toSorted()
        .at(-1) ?? winner.updatedAt
    puts.push({
      id: winner.id,
      key: REVIEW,
      scope: winner.scope,
      value,
      secret: false,
      updatedAt,
      updatedBy: REVIEW_MODE_MIGRATION_ACTOR,
    })
    note(winner, 'converted')
    for (const member of members) {
      if (member.entry.id === winner.id) continue
      removes.push(member.entry.id)
      note(member.entry, 'merged', winner.id)
    }
    for (const lift of group.lifts) {
      removes.push(lift.entry.id)
      note(lift.entry, 'dropped-lift')
    }
  }

  const removed = new Set(removes)
  const result = () => {
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    for (const put of puts) byId.set(put.id, put)
    for (const id of removed) byId.delete(id)
    return [...byId.values()].filter((entry) => entry.key === REVIEW)
  }
  const tighten = (entry: SettingEntry, value: MergeRequestReview, cause: string) => {
    const index = puts.findIndex((put) => put.id === entry.id)
    const next: SettingEntry = {
      ...entry,
      value,
      updatedBy: REVIEW_MODE_MIGRATION_ACTOR,
    }
    if (index === -1) puts.push(next)
    else puts[index] = next
    note(entry, 'tightened', cause)
  }

  const lifted = (scope: Scope, under: Scope) =>
    freezes.some(
      (lift) =>
        lift.lift &&
        !removed.has(lift.entry.id) &&
        scopeWithin(scope, lift.entry.scope) &&
        scopeSpecificity(lift.entry.scope) > scopeSpecificity(under),
    )
  for (const entry of result()) {
    if (fromLift.has(entry.id)) continue
    const value = parseReview(entry.value)
    if (strictness(value) === 2) continue
    const cover = frozenScopes.find(
      (frozen) =>
        scopeKey(frozen.scope) !== scopeKey(entry.scope) &&
        scopeWithin(entry.scope, frozen.scope) &&
        scopeSpecificity(entry.scope) >= scopeSpecificity(frozen.scope) &&
        !lifted(entry.scope, frozen.scope),
    )
    if (!cover) continue
    const reason = cover.reason ?? value.reason
    tighten(entry, { mode: 'requested', offer: false, ...(reason && { reason }) }, cover.id)
  }

  const probes = new Map<string, RepoRef>()
  for (const repo of repos) probes.set(`${repo.forge}:${repo.path}`, repo)
  for (const entry of entries) {
    const exact = exactRepoOf(entry.scope)
    if (exact && !probes.has(exact.pattern)) probes.set(exact.pattern, exact.repo)
  }
  for (const [pattern, repo] of probes) {
    const before = formerReview(entries, repo, now)
    const after = result()
    const resolved = resolveMergeRequestReview(after, repo)
    if (strictness(plainReview(resolved)) >= strictness(before)) continue
    const own = after.find((entry) => {
      const exact = !entry.secret && exactRepoOf(entry.scope)
      return (
        exact &&
        exact.repo.path === repo.path &&
        (exact.repo.forge === '' || exact.repo.forge === repo.forge)
      )
    })
    if (own) {
      tighten(own, before, `${repo.forge}:${repo.path}`)
      continue
    }
    const pin: SettingEntry = {
      id: `review-mode-migration:${pattern}`,
      key: REVIEW,
      scope: { repos: [pattern] },
      value: before,
      secret: false,
      updatedAt: now.toISOString(),
      updatedBy: REVIEW_MODE_MIGRATION_ACTOR,
    }
    puts.push(pin)
    note(pin, 'pinned', `${repo.forge}:${repo.path}`)
  }

  return { puts, removes, notes }
}
