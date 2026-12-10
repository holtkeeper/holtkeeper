import type { RepoFilter, UserPreferences, UserPreferencesInput } from '@holtkeeper/api'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { type Env, type ServerDeps, principalOf, readBody } from '../context.ts'

const repoFilters = [
  'all',
  'activity-1m',
  'activity-3m',
  'activity-6m',
] as const satisfies readonly RepoFilter[]

const preferencesSchema = z.object({
  repoFilter: z.enum(repoFilters).nullable().optional(),
})

const keyOf = (principalId: string) => `prefs:${principalId}`

const storedOf = (value: unknown): UserPreferences => {
  const parsed = z.object({ repoFilter: z.enum(repoFilters).optional() }).safeParse(value)
  return parsed.success && parsed.data.repoFilter ? { repoFilter: parsed.data.repoFilter } : {}
}

/** The signed-in principal's own UI preferences, kept in `Store.kv` under `prefs:<principal>`. */
export function preferenceRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()

  app.get('/me/preferences', async (c) => {
    const principal = principalOf(c)
    return c.json<UserPreferences>(storedOf(await deps.store.kv?.get(keyOf(principal.id))))
  })

  app.put('/me/preferences', async (c) => {
    const principal = principalOf(c)
    const kv = deps.store.kv
    if (!kv) throw new HTTPException(503, { message: 'this store keeps no preferences' })
    const input: UserPreferencesInput = await readBody(c, preferencesSchema)
    const previous = storedOf(await kv.get(keyOf(principal.id)))
    const next: UserPreferences = { ...previous }
    if (input.repoFilter === null) delete next.repoFilter
    else if (input.repoFilter !== undefined) next.repoFilter = input.repoFilter
    await kv.set(keyOf(principal.id), next)
    c.set('audit', {
      action: 'user.preferences',
      target: { type: 'user', id: principal.id },
      changes: [
        {
          field: 'repoFilter',
          ...(previous.repoFilter && { before: previous.repoFilter }),
          ...(next.repoFilter && { after: next.repoFilter }),
        },
      ],
    })
    return c.json<UserPreferences>(next)
  })

  return app
}
