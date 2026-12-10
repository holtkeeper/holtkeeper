import type { AuthProvider } from '@holtkeeper/auth'
import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { RepoRef } from '@holtkeeper/forge'
import { mergeRequestReview, resolveMergeRequestReview } from '@holtkeeper/settings'
import type { Job, ReviewGate, Store } from '@holtkeeper/store'

import { signInProviderFor } from './forge-actors.ts'
import { preferencesKey, storedPreferences } from './preferences.ts'

/** The built-in review analyzer. */
const REVIEW_ANALYZER = 'review'

/** How the bot treats one merge request right now. */
export type ReviewMode =
  | { mode: 'automatic' }
  | { mode: 'off'; level: 'repository' | 'personal' | 'merge-request'; reason?: string }
  | { mode: 'silent'; reason?: string }

type ModeDeps = {
  store: Pick<Store, 'settings' | 'reviewGates' | 'users'> & Partial<Pick<Store, 'kv'>>
  config: HoltkeeperConfig
  auth?: AuthProvider | undefined
}

/**
 * Whether `kind` reviews merge requests: the built-in `review` or the analyzer the `review`
 * command runs (`jobs.commands.review.analyzer`).
 */
export function isReviewAnalyzer(config: HoltkeeperConfig, kind: string): boolean {
  return kind === REVIEW_ANALYZER || kind === config.jobs?.commands?.review?.analyzer
}

/** The analyzer review requests queue: the `review` command's, else the built-in one. */
export const reviewAnalyzerOf = (config: HoltkeeperConfig) =>
  config.jobs?.commands?.review?.analyzer ?? REVIEW_ANALYZER

/**
 * Whether `repo` is silent (`mergeRequests.review` mode `silent`): `{ reason? }` when it is.
 * Reads the settings on every call, so a change in the panel applies to the next event or write.
 */
export async function silentFor(
  deps: { store: Pick<Store, 'settings'> },
  repo: RepoRef,
): Promise<{ reason?: string } | undefined> {
  const resolved = resolveMergeRequestReview(
    await deps.store.settings.list(mergeRequestReview.key),
    repo,
  )
  if (resolved.mode !== 'silent') return undefined
  return resolved.reason === undefined ? {} : { reason: resolved.reason }
}

/**
 * The review preference of the Holtkeeper user whose verified sign-in identity is the forge
 * account `authorId`; `undefined` when nobody signed in with it, the user is disabled, or the
 * forge is not the sign-in provider's.
 */
async function reviewPreferenceOf(
  deps: ModeDeps,
  repo: RepoRef,
  authorId: string | undefined,
): Promise<{ userId: string; automatic: boolean } | undefined> {
  const userId = await linkedUserOf(deps, repo, authorId)
  if (!userId) return undefined
  const stored = storedPreferences(await deps.store.kv?.get(preferencesKey(userId)))
  return { userId, automatic: stored.reviews?.automatic ?? true }
}

/** The enabled Holtkeeper user signed in with forge account `authorId` of `repo`'s forge. */
export async function linkedUserOf(
  deps: ModeDeps,
  repo: RepoRef,
  authorId: string | undefined,
): Promise<string | undefined> {
  if (!authorId || !deps.auth) return undefined
  const provider = signInProviderFor({ config: deps.config, auth: deps.auth }, repo.forge)
  if (!provider) return undefined
  const identity = await deps.store.users.findIdentity(provider, authorId)
  if (!identity) return undefined
  const user = await deps.store.users.getUser(identity.userId)
  return user && !user.disabled ? user.id : undefined
}

/**
 * How the bot treats merge request `mr` of `repo`, strongest first: a silent repository, the
 * merge request's own opt-out, the repository's `requested` mode, the author's preference, else
 * automatic. Without `mr` only the repository counts.
 */
export async function reviewModeFor(
  deps: ModeDeps,
  repo: RepoRef,
  mr?: { id: number; authorId?: string | undefined },
  gate?: ReviewGate,
): Promise<ReviewMode> {
  const resolved = resolveMergeRequestReview(
    await deps.store.settings.list(mergeRequestReview.key),
    repo,
  )
  const reason = resolved.reason === undefined ? {} : { reason: resolved.reason }
  if (resolved.mode === 'silent') return { mode: 'silent', ...reason }
  if (mr) {
    const current = gate ?? (await deps.store.reviewGates.get(repo, mr.id))
    if (current?.optedOutAt) return { mode: 'off', level: 'merge-request' }
  }
  if (resolved.mode === 'requested') return { mode: 'off', level: 'repository', ...reason }
  if (mr?.authorId) {
    const preference = await reviewPreferenceOf(deps, repo, mr.authorId)
    if (preference && !preference.automatic) return { mode: 'off', level: 'personal' }
  }
  return { mode: 'automatic' }
}

/** What a review job's options say about who asked for it. */
const requestOf = (options: Record<string, unknown>) => {
  const request = options.request
  return typeof request === 'object' && request !== null ? request : undefined
}

/**
 * Why a claimed review job must not run, for `WorkerOptions.cancelReason`: in a silent repository
 * every review but one requested after the job was queued; elsewhere an automatic review (queued
 * by a webhook or polling, not requested) once automatic review is off for its merge request,
 * the author's preference included (the author is read from the forge when `auth` can link it).
 */
export function reviewCancelReason(deps: ModeDeps) {
  return async (
    job: Pick<Job, 'analyzer' | 'repo' | 'options' | 'trigger' | 'createdAt'>,
  ): Promise<string | undefined> => {
    if (!isReviewAnalyzer(deps.config, job.analyzer)) return undefined
    const iid = typeof job.options.mergeRequest === 'number' ? job.options.mergeRequest : undefined
    const requested = requestOf(job.options) !== undefined
    const silent = await silentFor(deps, job.repo)
    if (silent) {
      if (requested && iid !== undefined) {
        const gate = await deps.store.reviewGates.get(job.repo, iid)
        if (gate?.requestedAt && gate.requestedAt <= job.createdAt) return undefined
      }
      if (job.options.replies === true && iid !== undefined) {
        const gate = await deps.store.reviewGates.get(job.repo, iid)
        if (gate?.requestedAt) return undefined
      }
      return `merge request reviews are silent${silent.reason ? `: ${silent.reason}` : ''}`
    }
    if (requested || job.options.replies === true || iid === undefined) return undefined
    if (job.trigger !== 'webhook' && job.trigger !== 'poll') return undefined
    const authorId = deps.auth
      ? await deps.config.forges[job.repo.forge]
          ?.create()
          .getMergeRequest?.(job.repo.path, iid)
          .then(
            (mr) => mr.authorId,
            () => undefined,
          )
      : undefined
    const mode = await reviewModeFor(deps, job.repo, { id: iid, authorId })
    return mode.mode === 'off' ? `automatic review is off (${levelText(mode.level)})` : undefined
  }
}

/** How the off level reads in logs and tool answers. */
export const levelText = (level: 'repository' | 'personal' | 'merge-request') =>
  level === 'personal' ? 'author preference' : level === 'merge-request' ? 'merge request' : level
