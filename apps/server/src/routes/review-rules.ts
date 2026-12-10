import { can } from '@holtkeeper/access'
import type {
  ReviewDraftState,
  ReviewProposalList,
  ReviewRulesBulkLinkResult,
  ReviewRulesEffective,
  ReviewRulesHistory,
  ReviewRulesView,
} from '@holtkeeper/api'
import type { RepoRef } from '@holtkeeper/forge'
import { REVIEW_MD } from '@holtkeeper/rules'
import {
  type ReviewLink,
  type ReviewLinkSource,
  ReviewFileVersionConflictError,
  type VirtualReviewFile,
} from '@holtkeeper/store'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import {
  type AppContext,
  type Env,
  type ServerDeps,
  authorize,
  forgeFor,
  parseRepo,
  principalOf,
  readBody,
  readQuery,
  repoKey,
} from '../context.ts'
import { setProposalsStatus } from '../review-proposals.ts'
import { reviewDrafts, writeReviewDraft } from '../review-rules-draft.ts'
import { repoRefOf, reviewRulesService } from '../review-rules.ts'
import { commitConventionsReader } from '../tools/commits.ts'

const repoField = z.string().min(3).max(500)
const textField = z.string().max(100_000)

const sourceSchema = z
  .object({
    repo: repoField,
    kind: z.enum(['file', 'virtual']),
    path: z.string().trim().min(1).max(500).optional(),
  })
  .refine((source) => source.kind === 'virtual' || Boolean(source.path), 'a file link needs a path')

const virtualSchema = z.object({
  repo: repoField,
  text: textField,
  expectedVersion: z.number().int().min(0).optional(),
})
const modeSchema = z.object({
  repo: repoField,
  useVirtual: z.boolean(),
  seedFromRepo: z.boolean().optional(),
})
const linkSchema = z.object({ repo: repoField, source: sourceSchema })
const bulkSchema = z.object({ source: sourceSchema, repos: z.array(repoField).min(1).max(500) })
const statusSchema = z.object({
  repo: repoField,
  ids: z.array(z.string().min(1).max(100)).min(1).max(200),
  status: z.enum(['open', 'dropped', 'applied']),
})
const draftSchema = z.object({
  repo: repoField,
  proposalIds: z.array(z.string().min(1).max(100)).max(50),
})
const applySchema = z.object({
  repo: repoField,
  text: textField,
  proposalIds: z.array(z.string().min(1).max(100)).max(200),
  baseVersion: z.number().int().min(0).optional(),
})
const proposalQuery = z.object({
  repo: repoField,
  status: z.enum(['open', 'dropped', 'applied']).optional(),
})
const effectiveQuery = z.object({ repo: repoField, files: z.string().max(20_000).optional() })

const repoOf = (value: string): RepoRef => {
  const repo = parseRepo(value)
  if (!repo) throw new HTTPException(400, { message: 'repo must look like <forge>:<path>' })
  return repo
}

const cleanSource = (source: z.infer<typeof sourceSchema>): ReviewLinkSource => ({
  repo: source.repo,
  kind: source.kind,
  ...(source.kind === 'file' && source.path && { path: source.path.replace(/^\/+/, '') }),
})

const actorOf = (c: AppContext) => principalOf(c).id

const reader = (c: AppContext, value: string) => {
  const repo = repoOf(value)
  authorize(c, 'repos:read', { kind: 'repo', repo })
  return repo
}
const manager = (c: AppContext, value: string) => {
  const repo = repoOf(value)
  authorize(c, 'repos:read', { kind: 'repo', repo })
  authorize(c, 'settings:write', { kind: 'repo', repo })
  return repo
}
const audit = (
  c: AppContext,
  action: string,
  repo: RepoRef,
  details: Record<string, unknown> = {},
) =>
  c.set('audit', {
    action,
    target: { type: 'review-rules', id: repoKey(repo), repo: repoKey(repo) },
    details,
  })

/**
 * The Rules tab (`/api/review-rules/*`): what the review bot reads for a repository, the virtual
 * REVIEW.md, links to other repositories' files, the suggestion queue and the AI draft. Reading
 * needs `repos:read` on the repository, changing anything `settings:write`; a link also needs
 * `settings:write` on its source repository, and effective rules leave out linked files of
 * sources the caller cannot read. A draft runs one model call in the background.
 */
export function reviewRuleRoutes(deps: ServerDeps) {
  const { store, config, now } = deps
  const app = new Hono<Env>()
  const conventions = commitConventionsReader({
    forgeOf: (forge) => forgeFor(config, forge),
    now,
  })
  const service = reviewRulesService({ store, config, now, conventions })
  const drafts = store.kv
    ? reviewDrafts({
        kv: store.kv,
        now,
        ...(deps.onBackground && { onBackground: deps.onBackground }),
      })
    : undefined

  const putFile = async (
    repo: RepoRef,
    input: { text: string; useVirtual: boolean; by: string; note?: string },
    expectedVersion?: number,
  ): Promise<VirtualReviewFile> => {
    try {
      return await store.reviewRules.putFile(
        {
          repo: repoKey(repo),
          text: input.text,
          useVirtual: input.useVirtual,
          at: now().toISOString(),
          by: input.by,
          ...(input.note && { note: input.note }),
        },
        expectedVersion,
      )
    } catch (error) {
      if (error instanceof ReviewFileVersionConflictError)
        throw new HTTPException(409, {
          message: `REVIEW.md changed meanwhile (now version ${error.stored}); reload and try again`,
        })
      throw error
    }
  }
  const sourceManaged = (c: AppContext, source: ReviewLinkSource) => {
    const ref = repoRefOf(source.repo)
    if (!ref || !config.forges[ref.forge])
      throw new HTTPException(400, { message: `unknown source repository ${source.repo}` })
    authorize(c, 'repos:read', { kind: 'repo', repo: ref })
    authorize(c, 'settings:write', { kind: 'repo', repo: ref })
  }

  app.get('/review-rules', async (c) => {
    const repo = reader(c, c.req.query('repo') ?? '')
    const view = await service.view(repo)
    const canManage = can(principalOf(c), 'settings:write', { kind: 'repo', repo })
    return c.json<ReviewRulesView>({ ...view, canManage })
  })

  app.get('/review-rules/effective', async (c) => {
    const query = readQuery(c, effectiveQuery)
    const repo = reader(c, query.repo)
    const files = query.files
      ?.split(',')
      .map((file) => file.trim())
      .filter(Boolean)
    const principal = principalOf(c)
    const resolved = await service.resolveForReview(repo, {
      repoFiles: await service.repoFiles(repo),
      ...(files?.length && { files }),
      canReadSource: (source) => {
        const ref = repoRefOf(source)
        return Boolean(ref && can(principal, 'repos:read', { kind: 'repo', repo: ref }))
      },
    })
    return c.json<ReviewRulesEffective>({
      text: resolved.text,
      sources: resolved.sources,
      reviewMd: resolved.reviewMd,
      warnings: resolved.warnings,
    })
  })

  app.put('/review-rules/virtual', async (c) => {
    const body = await readBody(c, virtualSchema)
    const repo = manager(c, body.repo)
    const current = await store.reviewRules.getFile(repoKey(repo))
    const file = await putFile(
      repo,
      { text: body.text, useVirtual: current?.useVirtual ?? false, by: actorOf(c) },
      body.expectedVersion,
    )
    audit(c, 'review-rules.virtual.update', repo, { version: file.version })
    return c.json<VirtualReviewFile>(file)
  })

  app.put('/review-rules/mode', async (c) => {
    const body = await readBody(c, modeSchema)
    const repo = manager(c, body.repo)
    const current = await store.reviewRules.getFile(repoKey(repo))
    const real = body.seedFromRepo
      ? (await service.repoFiles(repo)).find((file) => file.path === REVIEW_MD)
      : undefined
    const text = real?.text ?? current?.text ?? ''
    const file = await putFile(
      repo,
      {
        text,
        useVirtual: body.useVirtual,
        by: actorOf(c),
        ...(real && { note: 'seeded from the repository' }),
      },
      current?.version ?? 0,
    )
    audit(c, 'review-rules.mode', repo, {
      useVirtual: body.useVirtual,
      seeded: Boolean(real),
    })
    return c.json<VirtualReviewFile>(file)
  })

  app.get('/review-rules/history', async (c) => {
    const repo = reader(c, c.req.query('repo') ?? '')
    return c.json<ReviewRulesHistory>({ revisions: await store.reviewRules.history(repoKey(repo)) })
  })

  const addLink = async (c: AppContext, repo: RepoRef, source: ReviewLinkSource) => {
    if (source.repo === repoKey(repo))
      throw new HTTPException(400, { message: 'a repository cannot link its own files' })
    return store.reviewRules.addLink({
      id: crypto.randomUUID(),
      repo: repoKey(repo),
      source,
      createdAt: now().toISOString(),
      createdBy: actorOf(c),
    })
  }

  app.post('/review-rules/links', async (c) => {
    const body = await readBody(c, linkSchema)
    const repo = manager(c, body.repo)
    const source = cleanSource(body.source)
    sourceManaged(c, source)
    const link = await addLink(c, repo, source)
    audit(c, 'review-rules.link.add', repo, { source })
    return c.json<ReviewLink>(link, 201)
  })

  app.post('/review-rules/links/bulk', async (c) => {
    const body = await readBody(c, bulkSchema)
    const source = cleanSource(body.source)
    sourceManaged(c, source)
    const principal = principalOf(c)
    const linked: ReviewLink[] = []
    const skipped: ReviewRulesBulkLinkResult['skipped'] = []
    for (const value of new Set(body.repos)) {
      const repo = repoRefOf(value)
      if (!repo || !config.forges[repo.forge]) {
        skipped.push({ repo: value, reason: 'unknown repository' })
        continue
      }
      if (!can(principal, 'settings:write', { kind: 'repo', repo })) {
        skipped.push({ repo: value, reason: 'no settings:write' })
        continue
      }
      if (value === source.repo) {
        skipped.push({ repo: value, reason: 'the source repository itself' })
        continue
      }
      // oxlint-disable-next-line no-await-in-loop -- a handful of rows, kept in order
      linked.push(await addLink(c, repo, source))
    }
    c.set('audit', {
      action: 'review-rules.link.add',
      target: { type: 'review-rules', id: source.repo },
      details: { source, repos: linked.map((link) => link.repo), skipped: skipped.length },
    })
    return c.json<ReviewRulesBulkLinkResult>({ linked, skipped })
  })

  app.delete('/review-rules/links/:id', async (c) => {
    const id = c.req.param('id')
    const repoValue = c.req.query('repo') ?? ''
    const repo = manager(c, repoValue)
    const links = await store.reviewRules.links(repoKey(repo))
    const link = links.find((item) => item.id === id)
    if (!link) throw new HTTPException(404, { message: 'link not found' })
    await store.reviewRules.removeLink(id)
    audit(c, 'review-rules.link.remove', repo, { source: link.source })
    return c.body(null, 204)
  })

  app.get('/review-rules/proposals', async (c) => {
    const query = readQuery(c, proposalQuery)
    const repo = reader(c, query.repo)
    const proposals = await store.reviewRules.proposals({
      repo: repoKey(repo),
      status: [query.status ?? 'open'],
    })
    return c.json<ReviewProposalList>({ proposals })
  })

  app.post('/review-rules/proposals/status', async (c) => {
    const body = await readBody(c, statusSchema)
    const repo = manager(c, body.repo)
    const count = await setProposalsStatus(deps, repo, body.ids, body.status, actorOf(c))
    audit(c, `review-rules.proposal.${body.status === 'open' ? 'reopen' : body.status}`, repo, {
      ids: body.ids,
    })
    return c.json({ count })
  })

  const draftState = async (repo: RepoRef): Promise<ReviewDraftState> =>
    drafts ? drafts.read(repo) : { status: 'none' }

  app.get('/review-rules/draft', async (c) => {
    const repo = manager(c, c.req.query('repo') ?? '')
    return c.json<ReviewDraftState>(await draftState(repo))
  })

  app.post('/review-rules/draft', async (c) => {
    const body = await readBody(c, draftSchema)
    const repo = manager(c, body.repo)
    if (!drafts) throw new HTTPException(503, { message: 'drafts need a key-value store' })
    const agent = await deps.agentFor?.(repo)
    if (!agent)
      throw new HTTPException(409, { message: 'no AI agent is configured for this repository' })
    const own = (
      await Promise.all(body.proposalIds.map((id) => store.reviewRules.getProposal(id)))
    ).flatMap((proposal) => (proposal?.repo === repoKey(repo) ? [proposal] : []))
    const [root, files, linked, stored] = await Promise.all([
      service.effectiveRoot(repo),
      service.repoFiles(repo),
      service.linked(repo),
      store.reviewRules.getFile(repoKey(repo)),
    ])
    const forge = config.forges[repo.forge]?.create()
    const sha =
      root.kind === 'repo' ? await forge?.headCommit?.(repo.path).catch(() => undefined) : undefined
    const state = await drafts.start(repo, () =>
      writeReviewDraft(agent, {
        current: root.text,
        base:
          root.kind === 'repo'
            ? { kind: 'repo', ...(sha && { sha }) }
            : { kind: 'virtual', version: stored?.version ?? 0 },
        proposals: own,
        others: [
          ...files
            .filter((file) => file.kind === 'context')
            .map((file) => ({ label: file.path, text: file.text })),
          ...linked.flatMap((file) =>
            file.text
              ? [{ label: `${file.repo}${file.path ? `/${file.path}` : ''}`, text: file.text }]
              : [],
          ),
        ],
      }),
    )
    c.set('audit', {
      action: 'review-rules.draft',
      target: { type: 'review-rules', id: repoKey(repo), repo: repoKey(repo) },
      details: { proposals: own.length },
    })
    return c.json<ReviewDraftState>(state, 202)
  })

  app.post('/review-rules/apply', async (c) => {
    const body = await readBody(c, applySchema)
    const repo = manager(c, body.repo)
    const root = await service.effectiveRoot(repo)
    if (root.kind === 'repo')
      throw new HTTPException(409, {
        message: 'REVIEW.md lives in the repository: copy the text into a merge request',
      })
    const current = await store.reviewRules.getFile(repoKey(repo))
    const file = await putFile(
      repo,
      {
        text: body.text,
        useVirtual: current?.useVirtual ?? false,
        by: actorOf(c),
        ...(body.proposalIds.length && { note: `applied ${body.proposalIds.length} suggestions` }),
      },
      body.baseVersion ?? current?.version ?? 0,
    )
    const applied = body.proposalIds.length
      ? await setProposalsStatus(deps, repo, body.proposalIds, 'applied', actorOf(c))
      : 0
    audit(c, 'review-rules.virtual.update', repo, { version: file.version, applied })
    return c.json<VirtualReviewFile>(file)
  })

  return app
}
