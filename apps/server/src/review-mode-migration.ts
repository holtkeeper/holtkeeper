import type { RepoRef } from '@holtkeeper/forge'
import { planReviewModeMigration, type ReviewModeMigrationNote } from '@holtkeeper/settings'
import { SYSTEM_ACTOR, type Store } from '@holtkeeper/store'

/** The kv key that marks the review mode migration as done. */
export const REVIEW_MODE_MIGRATION_MARKER = 'migration:review-modes:v1'

const LEASE_KEY = 'migration:review-modes'
const LEASE_SECONDS = 120
const WAIT_STEP_MS = 1_000

const KEYS = ['mergeRequests.review', 'repo.freeze', 'repo.readOnly'] as const

const ownEvent = (note: ReviewModeMigrationNote) =>
  note.action === 'dropped-expired' ||
  note.action === 'dropped-lift' ||
  note.action === 'dropped-overridden' ||
  note.action === 'until-lost'

/** What `migrateReviewModes` did. */
export interface ReviewModeMigrationResult {
  status: 'done' | 'already'
  converted: number
  removed: number
}

/**
 * Moves the retired read-only and silent settings into `mergeRequests.review` once
 * (`planReviewModeMigration`, checking `repos` one by one): writes the planned entries, removes
 * the merged and dropped ones, appends one `settings.migrate` audit event per written entry and
 * per dropped or shortened entry, logs every `until` that could not be kept and every repository
 * kept from getting louder, then sets a kv marker. A process that finds the marker does nothing;
 * one that finds the lease held by another process waits for the marker (or the lease to free) up
 * to `waitMs` (default the lease's two minutes) and throws when neither comes, so the caller never
 * goes on unmigrated. Without kv it runs on every start, which changes nothing once the store is
 * migrated.
 */
export async function migrateReviewModes(deps: {
  store: Pick<Store, 'settings' | 'audit'> & Partial<Pick<Store, 'kv'>>
  now: () => Date
  repos?: () => Promise<readonly RepoRef[]>
  log?: (line: string) => void
  holder?: string
  waitMs?: number
  sleep?: (ms: number) => Promise<unknown>
}): Promise<ReviewModeMigrationResult> {
  const { store, now } = deps
  const kv = store.kv
  const holder = deps.holder ?? crypto.randomUUID()
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms))
  const deadline = Date.now() + (deps.waitMs ?? LEASE_SECONDS * 1000)
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- polls until the marker or the lease
    if (kv && (await kv.get(REVIEW_MODE_MIGRATION_MARKER)) !== undefined)
      return { status: 'already', converted: 0, removed: 0 }
    if (!kv?.acquireLease) break
    // oxlint-disable-next-line no-await-in-loop -- polls until the marker or the lease
    const lease = await kv.acquireLease(LEASE_KEY, holder, LEASE_SECONDS, now())
    if (lease.holder === holder) break
    if (Date.now() >= deadline)
      throw new Error('another process holds the review mode migration and did not finish it')
    // oxlint-disable-next-line no-await-in-loop -- polls until the marker or the lease
    await sleep(WAIT_STEP_MS)
  }
  try {
    const entries = (await Promise.all(KEYS.map((key) => store.settings.list(key)))).flat()
    const repos = (await deps.repos?.()) ?? []
    const plan = planReviewModeMigration(entries, now(), repos)
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    const at = now().toISOString()
    for (const put of plan.puts) await store.settings.put(put)
    for (const id of plan.removes) await store.settings.remove(id)
    const notesOf = (id: string) =>
      plan.notes.filter((note) => note.id === id || note.detail === id)
    const event = (targetId: string, details: Record<string, unknown>) =>
      store.audit
        .append({
          at,
          actor: SYSTEM_ACTOR,
          via: 'system',
          action: 'settings.migrate',
          target: { type: 'setting', id: targetId },
          outcome: 'ok',
          details,
        })
        .catch((error: unknown) => deps.log?.(`settings: migration audit failed: ${String(error)}`))
    for (const put of plan.puts) {
      const notes = notesOf(put.id)
      const from = [
        put.id,
        ...notes.filter((note) => note.action === 'merged').map((note) => note.id),
      ].flatMap((id) => {
        const before = byId.get(id)
        return before ? [{ key: before.key, id, value: before.value }] : []
      })
      await event(put.id, { from, to: put.value, notes })
    }
    for (const note of plan.notes.filter(ownEvent)) {
      const before = byId.get(note.id)
      await event(note.id, {
        action: note.action,
        ...(before && { from: [{ key: before.key, id: note.id, value: before.value }] }),
        ...(note.detail && { detail: note.detail }),
      })
      if (note.action === 'until-lost')
        deps.log?.(
          `settings: ${note.key} entry ${note.id} ended at ${note.detail}; the converted review mode lasts until removed`,
        )
    }
    for (const note of plan.notes)
      if (note.action === 'tightened' || note.action === 'pinned')
        deps.log?.(
          `settings: ${note.action} mergeRequests.review entry ${note.id} so ${note.detail} keeps its former review mode`,
        )
    if (plan.puts.length || plan.removes.length)
      deps.log?.(
        `settings: moved read-only and silent entries to mergeRequests.review (${plan.puts.length} written, ${plan.removes.length} removed)`,
      )
    await kv?.set(REVIEW_MODE_MIGRATION_MARKER, {
      at,
      converted: plan.puts.length,
      removed: plan.removes.length,
    })
    return { status: 'done', converted: plan.puts.length, removed: plan.removes.length }
  } finally {
    await kv?.releaseLease?.(LEASE_KEY, holder)
  }
}
