import type {
  OnboardingAddResult,
  OnboardingCheck,
  OnboardingPackages,
  OnboardingRepositoryList,
  OnboardingState,
} from '@holtkeeper/api'
import { ConfigError } from '@holtkeeper/core'
import { forgeErrorStatus } from '@holtkeeper/forge'
import { mergeRequestReview } from '@holtkeeper/settings'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import {
  type AppContext,
  type Env,
  type ServerDeps,
  principalOf,
  publicUrlOf,
  readBody,
  repoKey,
} from '../context.ts'
import { forgeConnections } from '../forge-connections.ts'
import { onboardingSession, onboardingState } from '../onboarding.ts'
import { checkBotMembership } from '../review-setup.ts'

const MAX_PATHS = 20
const paths = z.array(z.string().trim().min(1).max(500)).min(1).max(MAX_PATHS)
const pathsSchema = z.object({ paths })
const inviteSchema = z.object({
  path: z.string().trim().min(1).max(500),
  purpose: z.enum(['review', 'packages']),
})
const addSchema = z.object({
  paths,
  review: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('automatic') }),
    z.object({ mode: z.literal('requested'), offer: z.boolean() }),
  ]),
  webhook: z.boolean().optional(),
})

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Runs a forge call made as the person; a refusal keeps its meaning, anything else is a 502. */
async function onForge<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof HTTPException) throw error
    const status = forgeErrorStatus(error)
    if (status === 401)
      throw new HTTPException(409, { message: 'the GitLab connection ended; connect again' })
    throw new HTTPException(status === 403 || status === 422 ? 409 : 502, {
      message: messageOf(error),
    })
  }
}

/**
 * Adding repositories with one's own forge account (`/api/onboarding*`), for everyone signed in
 * with it: what they may add, whether the bot can work there, which repositories its packages come
 * from, inviting the bot as them, and adding. No permission is needed beyond the manage role on
 * the forge, which every change checks again with the person's own token. `DELETE
 * /onboarding/connection` forgets and revokes that token, and so does adding.
 */
export function onboardingRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()
  const connections = forgeConnections(deps)

  const sessionOf = async (c: AppContext) => {
    const session = await onForge(() => onboardingSession(deps, principalOf(c).id))
    if (!session) throw new HTTPException(409, { message: 'connect your GitLab account first' })
    return session
  }

  app.get('/onboarding', async (c) =>
    c.json<OnboardingState>(await onForge(() => onboardingState(deps, principalOf(c).id))),
  )

  app.delete('/onboarding/connection', async (c) => {
    await connections.drop(principalOf(c).id)
    return c.body(null, 204)
  })

  app.get('/onboarding/repositories', async (c) => {
    const session = await sessionOf(c)
    const search = (c.req.query('search') ?? '').trim().slice(0, 200)
    return c.json<OnboardingRepositoryList>({
      entries: await onForge(() => session.search(search)),
    })
  })

  app.post('/onboarding/check', async (c) => {
    const input = await readBody(c, pathsSchema)
    const session = await sessionOf(c)
    return c.json<OnboardingCheck>({
      repositories: await onForge(() => session.check([...new Set(input.paths)])),
    })
  })

  app.post('/onboarding/packages', async (c) => {
    const input = await readBody(c, pathsSchema)
    const session = await sessionOf(c)
    return c.json<OnboardingPackages>(
      await onForge(() => session.packages([...new Set(input.paths)])),
    )
  })

  app.post('/onboarding/invite', async (c) => {
    const input = await readBody(c, inviteSchema)
    const session = await sessionOf(c)
    if (session.access !== 'write')
      throw new HTTPException(409, { message: 'allow Holtkeeper to invite the bot as you first' })
    const role = input.purpose === 'review' ? 'developer' : 'reporter'
    await onForge(() => session.invite(input.path, role))
    c.set('audit', {
      action: 'repo.invite_bot',
      target: { type: 'repo', repo: repoKey({ forge: session.forge, path: input.path }) },
      details: { role },
    })
    return c.body(null, 204)
  })

  app.post('/onboarding/repositories', async (c) => {
    const input = await readBody(c, addSchema)
    const principal = principalOf(c)
    const { configSource, store } = deps
    if (!configSource || !store.config)
      throw new HTTPException(503, { message: 'panel-managed configuration is not available' })
    const session = await sessionOf(c)
    if (input.webhook && session.access !== 'write')
      throw new HTTPException(409, { message: 'allow Holtkeeper to create webhooks as you first' })
    const checked = await onForge(() => session.check([...new Set(input.paths)]))
    const refused = checked.filter((each) => each.blocked || each.bot !== 'ok')
    if (refused.length)
      throw new HTTPException(409, {
        message: `not ready to add: ${refused.map((each) => each.path).join(', ')}`,
      })

    const at = deps.now().toISOString()
    const meta = { updatedAt: at, updatedBy: principal.id }
    const { forge } = session
    const fresh = checked.filter((each) => !each.added)

    for (const { path, reviewLocked } of fresh) {
      if (reviewLocked) continue
      const key = repoKey({ forge, path })
      const own = (await store.settings.list(mergeRequestReview.key)).find(
        (entry) =>
          !entry.scope.all && entry.scope.repos?.length === 1 && entry.scope.repos[0] === key,
      )
      await store.settings.put({
        id: own?.id ?? crypto.randomUUID(),
        key: mergeRequestReview.key,
        scope: { repos: [key] },
        value: input.review,
        secret: false,
        ...meta,
      })
    }

    if (fresh.length) {
      const doc = await store.config.get('forge', forge)
      if (!doc) throw new HTTPException(409, { message: `forge ${forge} is not set in the panel` })
      const put = {
        id: forge,
        type: 'forge' as const,
        data: {
          ...doc.data,
          include: [
            ...new Set([...(doc.data.include ?? []), ...fresh.map((each) => each.path)]),
          ].toSorted(),
        },
        ...meta,
      }
      try {
        await configSource.preview({ put })
      } catch (error) {
        if (error instanceof ConfigError) throw new HTTPException(400, { message: error.message })
        throw error
      }
      await store.config.put(put)
      await configSource.refresh()
    }

    const access = await store.users.listRepoAccess(principal.id)
    const known = new Set(access.map((row) => repoKey(row)))
    await store.users.replaceRepoAccess(principal.id, [
      ...access,
      ...checked
        .filter((each) => !known.has(repoKey({ forge, path: each.path })))
        .map((each) => ({
          userId: principal.id,
          forge,
          path: each.path,
          level: session.level(each.yourRole),
          source: 'sign-in' as const,
          syncedAt: at,
        })),
    ])
    deps.auth.accessChanged?.(principal.id)

    const webhookFailed: OnboardingAddResult['webhookFailed'] = []
    const hooked: string[] = []
    if (input.webhook)
      for (const { path, youCanInvite } of fresh) {
        if (!youCanInvite) continue
        try {
          // oxlint-disable-next-line no-await-in-loop -- one hook after another keeps rate limits
          await session.createWebhook(path, publicUrlOf(deps, c))
          hooked.push(path)
        } catch (error) {
          webhookFailed.push({ path, error: messageOf(error) })
        }
      }
    deps.onBackground?.(
      Promise.allSettled(
        fresh.map((each) => checkBotMembership(deps, { forge, path: each.path })),
      ).then(() => undefined),
    )
    await connections.drop(principal.id)
    c.set('audit', {
      action: 'repo.add',
      target: { type: 'forge', id: forge },
      details: { repos: fresh.map((each) => each.path), review: input.review, webhooks: hooked },
    })
    return c.json<OnboardingAddResult>({
      added: fresh.map((each) => ({ forge, path: each.path })),
      reviewKept: fresh.filter((each) => each.reviewLocked).map((each) => each.path),
      webhookFailed,
    })
  })

  return app
}
