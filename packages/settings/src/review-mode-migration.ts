import type { Scope } from '@holtkeeper/access'
import type { SettingEntry } from '@holtkeeper/store'

import type { MergeRequestReview } from './definitions.ts'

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

/**
 * Plans moving the retired read-only and silent settings into `mergeRequests.review`: a `silent`
 * review entry, a `repo.freeze` entry that freezes and a `repo.readOnly: true` entry each become
 * `requested` without an offer at the same scope, keeping the reason. A lift (`frozen: false`)
 * becomes `automatic` only when nothing else is left at its exact scope. Entries of one scope
 * merge into one, the strictest value winning (no offer, then offer, then automatic), keeping the
 * id of the existing review entry and the newest `updatedAt`. Expired entries are dropped; a
 * future `until` cannot be kept and is noted. Secret or unreadable entries are left alone. Pure;
 * a plan over its own result is empty.
 */
export function planReviewModeMigration(
  entries: readonly SettingEntry[],
  now: Date,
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
    if (value.frozen === false)
      candidates.push({
        entry,
        value: { mode: 'automatic', ...(reason && { reason }) },
        lift: true,
      })
    else
      candidates.push({
        entry,
        value: { mode: 'requested', offer: false, ...(reason && { reason }) },
      })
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
      note(winner.entry, 'converted')
      for (const other of others) {
        removes.push(other.entry.id)
        note(other.entry, 'dropped-lift')
      }
      continue
    }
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

  return { puts, removes, notes }
}
