import type { UserPreferences, UserPreferencesInput } from '@holtkeeper/api'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { type Env, type ServerDeps, principalOf, readBody } from '../context.ts'
import {
  type StoredPreferences,
  preferencesKey,
  repoFilters,
  storedPreferences,
} from '../preferences.ts'

const preferencesSchema = z.object({
  repoFilter: z.enum(repoFilters).nullable().optional(),
  reviews: z.object({ automatic: z.boolean() }).optional(),
  mcpBannerHidden: z.boolean().optional(),
})

/**
 * The signed-in principal's own preferences, kept in `Store.kv` under `prefs:<principal>`: the
 * repository filter of lists, and whether Holtkeeper reviews their merge requests on its own
 * (matched to merge request authors through their sign-in identity, shown as `reviews.gitlab`),
 * and whether they hid the Overview's MCP banner.
 */
export function preferenceRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()

  const viewOf = async (principalId: string, stored: StoredPreferences) => {
    const provider = deps.auth.signIn?.provider
    const identity = provider
      ? (await deps.store.users.listIdentities(principalId)).find(
          (each) => each.provider === provider,
        )
      : undefined
    const view: UserPreferences = {
      ...(stored.repoFilter && { repoFilter: stored.repoFilter }),
      reviews: {
        automatic: stored.reviews?.automatic ?? true,
        ...(identity?.username && { gitlab: { username: identity.username } }),
      },
      ...(stored.mcpBannerHidden && { mcpBannerHidden: true as const }),
    }
    return view
  }

  app.get('/me/preferences', async (c) => {
    const principal = principalOf(c)
    const stored = storedPreferences(await deps.store.kv?.get(preferencesKey(principal.id)))
    return c.json<UserPreferences>(await viewOf(principal.id, stored))
  })

  app.put('/me/preferences', async (c) => {
    const principal = principalOf(c)
    const kv = deps.store.kv
    if (!kv) throw new HTTPException(503, { message: 'this store keeps no preferences' })
    const input: UserPreferencesInput = await readBody(c, preferencesSchema)
    const previous = storedPreferences(await kv.get(preferencesKey(principal.id)))
    const next: StoredPreferences = { ...previous }
    if (input.repoFilter === null) delete next.repoFilter
    else if (input.repoFilter !== undefined) next.repoFilter = input.repoFilter
    if (input.reviews) next.reviews = { automatic: input.reviews.automatic }
    if (input.mcpBannerHidden === true) next.mcpBannerHidden = true
    else if (input.mcpBannerHidden === false) delete next.mcpBannerHidden
    await kv.set(preferencesKey(principal.id), next)
    const before = previous.reviews?.automatic ?? true
    const after = next.reviews?.automatic ?? true
    c.set('audit', {
      action: 'user.preferences',
      target: { type: 'user', id: principal.id },
      changes: [
        ...(input.repoFilter !== undefined
          ? [
              {
                field: 'repoFilter',
                ...(previous.repoFilter && { before: previous.repoFilter }),
                ...(next.repoFilter && { after: next.repoFilter }),
              },
            ]
          : []),
        ...(input.reviews ? [{ field: 'reviews.automatic', before, after }] : []),
        ...(input.mcpBannerHidden !== undefined
          ? [
              {
                field: 'mcpBannerHidden',
                before: previous.mcpBannerHidden === true,
                after: next.mcpBannerHidden === true,
              },
            ]
          : []),
      ],
    })
    return c.json<UserPreferences>(await viewOf(principal.id, next))
  })

  return app
}
