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

const inputSchema = z.union([
  z.object({ inherit: z.literal(true) }),
  z.object({
    mode: z.enum(['automatic', 'requested', 'silent']),
    reason: z.string().trim().min(1).max(500).optional(),
  }),
])

const KEY = mergeRequestReview.key

/** Entries for exactly `repo` (scope `{ repos: ['forge:path'] }`). */
const isOwnEntry = (entry: SettingEntry, repo: RepoRef) =>
  entry.key === KEY &&
  !entry.scope.all &&
  entry.scope.repos?.length === 1 &&
  entry.scope.repos[0] === repoKey(repo)

/** The repository's review settings view from the stored entries. */
function repoReviewView(
  entries: readonly SettingEntry[],
  repo: RepoRef,
  canEdit: boolean,
): RepoReviewSettings {
  const resolved = resolveMergeRequestReview(entries, repo)
  const entry = resolved.entry
  const source = !entry ? 'default' : isOwnEntry(entry, repo) ? 'repository' : 'inherited'
  const pattern =
    source === 'inherited' && entry
      ? entry.scope.all
        ? 'everything'
        : entry.scope.repos?.join(', ')
      : undefined
  return {
    mode: resolved.mode,
    ...(resolved.reason && { reason: resolved.reason }),
    source,
    ...(pattern && { pattern }),
    canEdit,
  }
}

/**
 * `GET /api/repos/review?repo=` (`repos:read`) and `PUT /api/repos/review?repo=`
 * (`settings:write` on the repository): the repository's `mergeRequests.review` mode, and the
 * repository-exact entry people who manage the repository set to `automatic` or `requested`, or
 * remove (`inherit`). `silent` is refused here, and so is any change while the repository is
 * silent: the silent list is kept in Settings.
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
    const input = await readBody(c, inputSchema)
    if ('mode' in input && input.mode === 'silent')
      throw new HTTPException(400, {
        message: 'the silent list is kept in Settings › Policies by an admin',
      })
    const entries = await deps.store.settings.list(KEY)
    const own = entries.filter((entry) => isOwnEntry(entry, repo))
    const before = repoReviewView(entries, repo, true)
    if (before.mode === 'silent')
      throw new HTTPException(409, {
        message: 'this repository is silent: an admin changes that in Settings › Policies',
      })
    for (const entry of own.slice(1)) await deps.store.settings.remove(entry.id)
    const value: RepoReviewInput | { mode: 'silent' } = input
    if ('inherit' in value) {
      if (own[0]) await deps.store.settings.remove(own[0].id)
    } else if (value.mode !== 'silent')
      await deps.store.settings.put({
        id: own[0]?.id ?? crypto.randomUUID(),
        key: KEY,
        scope: { repos: [repoKey(repo)] },
        value: {
          mode: value.mode,
          ...('reason' in value && value.reason && { reason: value.reason }),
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
