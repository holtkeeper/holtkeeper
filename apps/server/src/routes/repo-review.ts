import { can } from '@holtkeeper/access'
import type { RepoReviewInput, RepoReviewSettings } from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import { mergeRequestReview, resolveMergeRequestReview } from '@holtkeeper/settings'
import type { SettingEntry } from '@holtkeeper/store'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import {
  type Env,
  type ServerDeps,
  authorize,
  parseRepo,
  readBody,
  readQuery,
  repoKey,
} from '../context.ts'

const querySchema = z.object({ repo: z.string().min(3).max(500) })

const reasonSchema = z.string().trim().min(1).max(500).optional()

const inputSchema = z.union([
  z.object({ inherit: z.literal(true) }),
  z.object({ mode: z.literal('automatic'), reason: reasonSchema }),
  z.object({
    mode: z.literal('requested'),
    offer: z.boolean().default(true),
    reason: reasonSchema,
  }),
])

const KEY = mergeRequestReview.key

/** Entries for exactly `repo` (scope `{ repos: ['forge:path'] }`). */
const isOwnEntry = (entry: SettingEntry, repo: RepoRef) =>
  entry.key === KEY &&
  !entry.scope.all &&
  entry.scope.repos?.length === 1 &&
  entry.scope.repos[0] === repoKey(repo)

const patternOf = (entry: SettingEntry) =>
  entry.scope.all ? 'everything' : entry.scope.repos?.join(', ')

/** The repository's review settings view from the stored entries. */
function repoReviewView(
  entries: readonly SettingEntry[],
  repo: RepoRef,
  canEdit: boolean,
): RepoReviewSettings {
  const resolved = resolveMergeRequestReview(entries, repo)
  const entry = resolved.entry
  const source = !entry ? 'default' : isOwnEntry(entry, repo) ? 'repository' : 'inherited'
  const pattern = source === 'inherited' && entry ? patternOf(entry) : undefined
  const below =
    source === 'repository'
      ? resolveMergeRequestReview(
          entries.filter((item) => !isOwnEntry(item, repo)),
          repo,
        )
      : undefined
  const belowPattern = below?.entry && patternOf(below.entry)
  return {
    mode: resolved.mode,
    ...(resolved.mode === 'requested' && { offer: resolved.offer }),
    ...(resolved.reason && { reason: resolved.reason }),
    source,
    ...(pattern && { pattern }),
    ...(below && {
      inherited: {
        mode: below.mode,
        ...(below.mode === 'requested' && { offer: below.offer }),
        ...(below.reason && { reason: below.reason }),
        ...(belowPattern && { pattern: belowPattern }),
      },
    }),
    canEdit,
  }
}

/**
 * `GET /api/repos/review?repo=` (`repos:read`) and `PUT /api/repos/review?repo=`
 * (`settings:write` on the repository): the repository's `mergeRequests.review` mode, and the
 * repository-exact entry people who manage the repository set to `automatic` or `requested`
 * (with or without the offer on new merge requests), or remove (`inherit`). Under a broader entry
 * that offers nothing, a value that posts more (automatic, or with the offer) also needs
 * `settings:write` on that entry's scope.
 */
export function repoReviewRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()

  const repoOf = (value: string) => {
    const repo = parseRepo(value)
    if (!repo || !(repo.forge in deps.config.forges))
      throw new HTTPException(404, { message: 'unknown repository' })
    return repo
  }

  app.get('/repos/review', async (c) => {
    const repo = repoOf(readQuery(c, querySchema).repo)
    const principal = authorize(c, 'repos:read', { kind: 'repo', repo })
    const canEdit = can(principal, 'settings:write', { kind: 'repo', repo })
    return c.json<RepoReviewSettings>(
      repoReviewView(await deps.store.settings.list(KEY), repo, canEdit),
    )
  })

  app.put('/repos/review', async (c) => {
    const repo = repoOf(readQuery(c, querySchema).repo)
    const principal = authorize(c, 'settings:write', { kind: 'repo', repo })
    const input: RepoReviewInput = await readBody(c, inputSchema)
    const entries = await deps.store.settings.list(KEY)
    const own = entries.filter((entry) => isOwnEntry(entry, repo))
    const broader = resolveMergeRequestReview(
      entries.filter((entry) => !isOwnEntry(entry, repo)),
      repo,
    )
    const louder = 'inherit' in input ? false : input.mode === 'automatic' || input.offer !== false
    if (
      louder &&
      broader.entry &&
      broader.mode === 'requested' &&
      !broader.offer &&
      !can(principal, 'settings:write', { kind: 'scope', scope: broader.entry.scope })
    )
      throw new HTTPException(403, {
        message: `${patternOf(broader.entry)} is reviewed only when asked, with nothing offered; only someone who manages ${patternOf(broader.entry)} can change that for this repository`,
      })
    const before = repoReviewView(entries, repo, true)
    for (const entry of own.slice(1)) await deps.store.settings.remove(entry.id)
    if ('inherit' in input) {
      if (own[0]) await deps.store.settings.remove(own[0].id)
    } else
      await deps.store.settings.put({
        id: own[0]?.id ?? crypto.randomUUID(),
        key: KEY,
        scope: { repos: [repoKey(repo)] },
        value: {
          mode: input.mode,
          ...(input.mode === 'requested' && { offer: input.offer ?? true }),
          ...(input.reason && { reason: input.reason }),
        },
        secret: false,
        updatedAt: deps.now().toISOString(),
        updatedBy: principal.id,
      })
    const after = repoReviewView(await deps.store.settings.list(KEY), repo, true)
    c.set('audit', {
      action: 'repo.review',
      target: { type: 'repo', repo: repoKey(repo) },
      changes: [
        { field: 'mode', before: before.mode, after: after.mode },
        ...(before.offer !== after.offer
          ? [{ field: 'offer', before: before.offer, after: after.offer }]
          : []),
        ...(before.reason !== after.reason
          ? [{ field: 'reason', before: before.reason, after: after.reason }]
          : []),
        ...(before.source !== after.source
          ? [{ field: 'source', before: before.source, after: after.source }]
          : []),
      ],
    })
    return c.json<RepoReviewSettings>({ ...after, canEdit: true })
  })

  return app
}
