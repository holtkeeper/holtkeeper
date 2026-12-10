import { type Principal, can } from '@holtkeeper/access'
import type {
  PickerFileRow,
  PickerFilesAnswer,
  PickerRepoRow,
  PickerReposAnswer,
  ReviewDefaultsView,
  ReviewDraftState,
  ReviewProposalList,
  ReviewRulesConventions,
  ReviewRulesEffective,
  ReviewRulesHistory,
  ReviewRulesPageProblems,
  ReviewRulesPageView,
  ReviewRulesPreview,
} from '@holtkeeper/api'
import { renderCommitConventions } from '@holtkeeper/commit-conventions'
import type { RepoRef } from '@holtkeeper/forge'
import {
  REVIEW_CORE_NOTE,
  isReviewDefault,
  reviewDefaultGroups,
  reviewDefaults,
} from '@holtkeeper/review'
import {
  MAX_PAGE_CHARS,
  type PageProblem,
  REVIEW_MD,
  countRules,
  directiveOf,
  folderOf,
  includeKey,
  normalizePageText,
  pageProblems,
  parseRulesPage,
  repoPathOf,
} from '@holtkeeper/rules'
import {
  resolveSetting,
  reviewDefaultsOffSchema,
  type ReviewDefaultsOff,
} from '@holtkeeper/settings'
import { ReviewFileVersionConflictError, type SettingEntry } from '@holtkeeper/store'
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
import { reviewPageService } from '../review-page.ts'
import { setProposalsStatus } from '../review-proposals.ts'
import { reviewDrafts, writeReviewDraft } from '../review-rules-draft.ts'
import { readRulesIndex, readRulesSummaries, repoRefOf } from '../review-rules.ts'
import { rulesIndex } from '../rules-index.ts'
import { commitConventionsReader } from '../tools/commits.ts'
import { listedRepos } from '../updates.ts'

const repoField = z.string().min(3).max(500)
const idField = z.string().min(1).max(100)
const DEFAULTS_KEY = 'review.defaults'
const RECENT_MAX = 20
const RECENT_TTL_SECONDS = 180 * 24 * 3600
const INCLUDERS_TTL_MS = 30_000

const pageSchema = z.object({
  repo: repoField,
  text: z.string().max(MAX_PAGE_CHARS),
  expectedVersion: z.number().int().min(0),
  appliedProposalIds: z.array(idField).max(200).optional(),
})
const statusSchema = z.object({
  repo: repoField,
  ids: z.array(idField).min(1).max(200),
  status: z.enum(['open', 'dropped', 'applied']),
})
const draftSchema = z.object({ repo: repoField, proposalIds: z.array(idField).max(50) })
const proposalQuery = z.object({
  repo: repoField,
  status: z.enum(['open', 'dropped', 'applied']).optional(),
})
const effectiveQuery = z.object({ repo: repoField, files: z.string().max(20_000).optional() })
const previewQuery = z.union([
  z.object({ repo: repoField, line: z.coerce.number().int().min(1) }),
  z.object({ repo: repoField, include: z.string().trim().min(2).max(2_000) }),
])
const defaultsSchema = z.union([
  z.object({ repo: repoField, allOn: z.literal(true) }),
  z.object({
    repo: repoField,
    id: idField,
    on: z.literal(false),
    reason: z.string().trim().max(500).optional(),
  }),
  z.object({ repo: repoField, id: idField, on: z.literal(true) }),
])
const pickerReposQuery = z.object({
  repo: repoField,
  q: z.string().max(200).optional(),
  hasReviewMd: z.enum(['0', '1']).optional(),
  group: z.string().max(500).optional(),
  recent: z.enum(['0', '1']).optional(),
  cursor: z.string().regex(/^\d+$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
})
const pickerFilesQuery = z.object({
  repo: repoField,
  target: repoField,
  q: z.string().max(200).optional(),
})
const recentSchema = z.array(z.string())

const repoOf = (value: string): RepoRef => {
  const repo = parseRepo(value)
  if (!repo) throw new HTTPException(400, { message: 'repo must look like <forge>:<path>' })
  return repo
}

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

const nameOf = (repo: string) => {
  const path = repoPathOf(repo)
  return path.slice(path.lastIndexOf('/') + 1)
}
const groupOf = (repo: string) => repoPathOf(repo).split('/').slice(0, -1).join('/')

const canReadOf = (principal: Principal) => (repo: RepoRef) =>
  can(principal, 'repos:read', { kind: 'repo', repo })
const recentKey = (principal: Principal) => `rules-picker:recent:${principal.id}`

/** How well `q` matches a repository: name prefix 3, name 2, path 1, letters in order 0.5. */
function pickerScore(q: string, repo: string): number {
  if (!q) return 1
  const query = q.toLowerCase()
  const name = nameOf(repo).toLowerCase()
  const path = repoPathOf(repo).toLowerCase()
  if (name.startsWith(query)) return 3
  if (name.includes(query)) return 2
  if (path.includes(query)) return 1
  let at = 0
  for (const char of path) if (char === query[at]) at++
  return at === query.length ? 0.5 : 0
}

/**
 * The Rules tab (`/api/review-rules/*`): the repository's rules page, include previews, "What
 * the bot reads", Holtkeeper defaults, the include picker, suggestions and the AI draft.
 * Reading needs `repos:read` on the repository, changing anything `settings:write`; a save also
 * needs `repos:read` on every repository the page newly includes. A draft runs one model call
 * in the background.
 */
export function reviewRuleRoutes(deps: ServerDeps) {
  const { store, config, now } = deps
  const app = new Hono<Env>()
  const conventions = commitConventionsReader({
    forgeOf: (forge) => forgeFor(config, forge),
    now,
  })
  const listed = async () => listedRepos(store.kv, config)
  const knownRepo = async (repo: RepoRef) => {
    const repos = (await listed()).filter((item) => item.forge === repo.forge)
    return repos.length === 0 || repos.some((item) => item.path === repo.path)
  }
  const pages = reviewPageService({ store, config, now, knownRepo })
  const index = store.kv ? rulesIndex({ kv: store.kv, config, now }) : undefined
  const drafts = store.kv
    ? reviewDrafts({
        kv: store.kv,
        now,
        ...(deps.onBackground && { onBackground: deps.onBackground }),
      })
    : undefined
  const background = (work: Promise<unknown>) => {
    const quiet = work.catch(() => undefined)
    deps.onBackground?.(quiet)
  }
  const recentOf = async (principal: Principal) =>
    recentSchema.safeParse(await store.kv?.get(recentKey(principal))).data ?? []
  let includers: { at: number; value: Promise<Map<string, string[]>> } | undefined
  const includersOf = () => {
    if (!includers || Date.now() - includers.at > INCLUDERS_TTL_MS) {
      const value = store.reviewRules
        .includeCounts()
        .then((counts) => new Map([...counts].map(([key, count]) => [key, count.includers])))
      value.catch(() => {
        includers = undefined
      })
      includers = { at: Date.now(), value }
    }
    return includers.value
  }

  app.get('/review-rules/page', async (c) => {
    const repo = reader(c, c.req.query('repo') ?? '')
    const principal = principalOf(c)
    const view = await pages.view(repo, canReadOf(principal))
    const canManage = can(principal, 'settings:write', { kind: 'repo', repo })
    const updatedByName =
      view.updatedBy && (await store.users.getUser(view.updatedBy).catch(() => undefined))?.name
    return c.json<ReviewRulesPageView>({
      ...view,
      canManage,
      ...(updatedByName && { updatedByName }),
    })
  })

  app.put('/review-rules/page', async (c) => {
    const body = await readBody(c, pageSchema)
    const repo = manager(c, body.repo)
    const principal = principalOf(c)
    const self = repoKey(repo)
    const text = normalizePageText(body.text)
    const nodes = parseRulesPage(text)
    const before = await pages.pageOf(repo)
    if (before.computed && before.incomplete)
      throw new HTTPException(503, {
        message:
          "the repository's files could not be read, so the page it starts from is not known yet; try again in a moment",
      })
    const previous = new Set(
      parseRulesPage(before.text).flatMap((node) =>
        node.kind === 'include' ? [includeKey(node.target, self)] : [],
      ),
    )
    const problems: PageProblem[] = pageProblems(nodes, self)
    const added: string[] = []
    for (const node of nodes) {
      if (node.kind !== 'include' || node.target.kind === 'local') continue
      const key = includeKey(node.target, self)
      const ref = repoRefOf(node.target.repo)
      if (!ref || ref.forge !== repo.forge) {
        problems.push({
          line: node.line,
          message: 'Only repositories on the same forge can be included.',
        })
        continue
      }
      if (previous.has(key)) continue
      // oxlint-disable-next-line no-await-in-loop -- at most 30 directives
      if (!(ref.forge in config.forges) || !(await knownRepo(ref))) {
        problems.push({ line: node.line, message: `Holtkeeper does not know ${ref.path}.` })
        continue
      }
      added.push(key)
      if (!can(principal, 'repos:read', { kind: 'repo', repo: ref }))
        problems.push({ line: node.line, message: `You cannot read ${ref.path}` })
    }
    if (problems.length)
      return c.json<ReviewRulesPageProblems>(
        { message: 'the page has lines that cannot be saved', problems },
        400,
      )
    const stored = await store.reviewRules.getFile(self)
    const expected =
      before.computed && body.expectedVersion === 0 ? (stored?.version ?? 0) : body.expectedVersion
    const applied = body.appliedProposalIds ?? []
    const file = await store.reviewRules
      .putFile(
        {
          repo: self,
          text,
          kind: 'page',
          useVirtual: false,
          at: now().toISOString(),
          by: principal.id,
          ...(before.computed
            ? { note: 'Started from the computed page' }
            : applied.length
              ? { note: `applied ${applied.length} suggestions` }
              : {}),
        },
        expected,
      )
      .catch((error: unknown) => {
        if (error instanceof ReviewFileVersionConflictError)
          throw new HTTPException(409, {
            message: `the rules page changed meanwhile (now version ${error.stored}); reload and try again`,
          })
        throw error
      })
    await store.reviewRules.replaceLinks(
      self,
      pages.includesOf(repo, nodes),
      now().toISOString(),
      principal.id,
    )
    const count = applied.length
      ? await setProposalsStatus(deps, repo, applied, 'applied', principal.id)
      : 0
    const current = new Set(
      nodes.flatMap((node) => (node.kind === 'include' ? [includeKey(node.target, self)] : [])),
    )
    const addedRepos = nodes.flatMap((node) =>
      node.kind === 'include' &&
      node.target.kind !== 'local' &&
      added.includes(includeKey(node.target, self))
        ? [node.target.repo]
        : [],
    )
    if (store.kv && addedRepos.length) {
      const recent = await recentOf(principal)
      const next = [...new Set([...addedRepos.toReversed(), ...recent])].slice(0, RECENT_MAX)
      await store.kv.set(recentKey(principal), next, RECENT_TTL_SECONDS)
    }
    audit(c, 'review-rules.page.update', repo, {
      version: file.version,
      added: [...current].filter((key) => !previous.has(key)),
      removed: [...previous].filter((key) => !current.has(key)),
      applied: count,
    })
    const view = await pages.view(repo, canReadOf(principal))
    return c.json<ReviewRulesPageView>({ ...view, canManage: true })
  })

  app.get('/review-rules/history', async (c) => {
    const repo = reader(c, c.req.query('repo') ?? '')
    return c.json<ReviewRulesHistory>({ revisions: await store.reviewRules.history(repoKey(repo)) })
  })

  app.get('/review-rules/preview', async (c) => {
    const query = readQuery(c, previewQuery)
    const repo = reader(c, query.repo)
    const found = await pages.preview(
      repo,
      'line' in query ? { line: query.line } : { include: query.include },
      canReadOf(principalOf(c)),
    )
    if (!found)
      throw new HTTPException(404, {
        message: 'line' in query ? `no include on line ${query.line}` : 'not an include line',
      })
    return c.json<ReviewRulesPreview>(found)
  })

  app.get('/review-rules/effective', async (c) => {
    const query = readQuery(c, effectiveQuery)
    const repo = reader(c, query.repo)
    const files = query.files
      ?.split(',')
      .map((file) => file.trim())
      .filter(Boolean)
    return c.json<ReviewRulesEffective>(
      await pages.effective(repo, {
        ...(files?.length && { files }),
        canRead: canReadOf(principalOf(c)),
      }),
    )
  })

  app.get('/review-rules/conventions', async (c) => {
    const repo = reader(c, c.req.query('repo') ?? '')
    const found = await conventions(repo).catch(() => undefined)
    return c.json<ReviewRulesConventions | null>(
      found
        ? {
            text: renderCommitConventions(found),
            pushRules: found.pushRules,
            ...(found.history && { historyCommits: found.history.commits }),
          }
        : null,
    )
  })

  const defaultsEntry = async (repo: RepoRef) => {
    const entries = await store.settings.list(DEFAULTS_KEY)
    const entry = resolveSetting(entries, DEFAULTS_KEY, repo)
    const own = entries.find(
      (item) =>
        item.scope.repos?.length === 1 && item.scope.repos[0] === repoKey(repo) && !item.scope.all,
    )
    const value: ReviewDefaultsOff = reviewDefaultsOffSchema.safeParse(entry?.value ?? {}).data ?? {
      off: [],
    }
    return { entry, own, value }
  }

  const defaultsView = async (repo: RepoRef, canManage: boolean): Promise<ReviewDefaultsView> => {
    const { entry, value } = await defaultsEntry(repo)
    const off = new Map(
      value.off.filter((item) => isReviewDefault(item.id)).map((item) => [item.id, item]),
    )
    const own = entry?.scope.repos?.length === 1 && entry.scope.repos[0] === repoKey(repo)
    const source = !entry ? 'default' : own && !entry.scope.all ? 'repository' : 'inherited'
    const pattern =
      source === 'inherited' && entry
        ? entry.scope.all
          ? 'everything'
          : entry.scope.repos?.join(', ')
        : undefined
    return {
      groups: reviewDefaultGroups.map((group) => ({
        id: group.id,
        label: group.label,
        items: reviewDefaults
          .filter((item) => item.group === group.id)
          .map((item) => {
            const stamp = off.get(item.id)
            return {
              id: item.id,
              label: item.label,
              ...(item.detail && { detail: item.detail }),
              ...(item.appliesTo && { appliesTo: item.appliesTo }),
              on: !stamp,
              ...(stamp && {
                off: {
                  by: stamp.by,
                  ...(stamp.byName && { byName: stamp.byName }),
                  at: stamp.at,
                  ...(stamp.reason && { reason: stamp.reason }),
                },
              }),
            }
          }),
      })),
      core: REVIEW_CORE_NOTE,
      on: reviewDefaults.length - off.size,
      total: reviewDefaults.length,
      source,
      ...(pattern && { pattern }),
      canManage,
    }
  }

  app.get('/review-rules/defaults', async (c) => {
    const repo = reader(c, c.req.query('repo') ?? '')
    const canManage = can(principalOf(c), 'settings:write', { kind: 'repo', repo })
    return c.json<ReviewDefaultsView>(await defaultsView(repo, canManage))
  })

  app.put('/review-rules/defaults', async (c) => {
    const body = await readBody(c, defaultsSchema)
    const repo = manager(c, body.repo)
    const principal = principalOf(c)
    if ('id' in body && !isReviewDefault(body.id))
      throw new HTTPException(400, { message: `unknown default ${body.id}` })
    const { own, value } = await defaultsEntry(repo)
    const before = value.off.map((item) => item.id)
    let off = value.off
    if ('allOn' in body) off = []
    else if (body.on) off = off.filter((item) => item.id !== body.id)
    else if (!off.some((item) => item.id === body.id))
      off = [
        ...off,
        {
          id: body.id,
          by: principal.id,
          ...(principal.name && { byName: principal.name }),
          at: now().toISOString(),
          ...(body.reason && { reason: body.reason }),
        },
      ]
    const entry: SettingEntry = {
      id: own?.id ?? crypto.randomUUID(),
      key: DEFAULTS_KEY,
      scope: { repos: [repoKey(repo)] },
      value: { off },
      secret: false,
      updatedAt: now().toISOString(),
      updatedBy: principal.id,
    }
    await store.settings.put(entry)
    c.set('audit', {
      action: 'review-rules.defaults',
      target: { type: 'review-rules', id: repoKey(repo), repo: repoKey(repo) },
      changes: [{ field: 'off', before, after: off.map((item) => item.id) }],
    })
    return c.json<ReviewDefaultsView>(await defaultsView(repo, true))
  })

  app.get('/review-rules/picker/repos', async (c) => {
    const query = readQuery(c, pickerReposQuery)
    const repo = reader(c, query.repo)
    const principal = principalOf(c)
    const self = repoKey(repo)
    const q = (query.q ?? '').trim().replace(/^@+/, '')
    const candidates = (await listed()).filter(
      (item) =>
        item.forge === repo.forge && can(principal, 'repos:read', { kind: 'repo', repo: item }),
    )
    if (!candidates.some((item) => repoKey(item) === self)) candidates.push(repo)
    const [byIncluded, recent, summaries] = await Promise.all([
      includersOf(),
      recentOf(principal),
      readRulesSummaries(store.kv, repo.forge),
    ])
    const recentSet = new Set(recent)
    const canRead = canReadOf(principal)
    const readable = new Map<string, boolean>()
    const readableIncluder = (key: string) => {
      let known = readable.get(key)
      if (known === undefined) {
        const ref = repoRefOf(key)
        known = Boolean(ref && canRead(ref))
        readable.set(key, known)
      }
      return known
    }
    const rowOf = (item: RepoRef): PickerRepoRow => {
      const key = repoKey(item)
      const entry = summaries.get(item.path)
      const included = (byIncluded.get(key) ?? []).filter(readableIncluder).length
      return {
        repo: key,
        name: nameOf(key),
        group: groupOf(key),
        reviewMd: entry ? entry.reviewMd : 'unknown',
        ...(entry && { rules: entry.rules, docs: entry.docsTotal }),
        ...(included && key !== self && { includedIn: included }),
        ...(recentSet.has(key) && { recent: true as const }),
      }
    }
    const rows = candidates.map(rowOf)
    const scored = rows
      .map((row) => ({ row, score: pickerScore(q, row.repo) }))
      .filter(({ row, score }) => score > 0 || row.repo === self)
    const groups = new Map<string, number>()
    for (const { row } of scored) {
      const top = row.group.split('/')[0] ?? ''
      if (top) groups.set(top, (groups.get(top) ?? 0) + 1)
    }
    const inGroup = (row: PickerRepoRow) =>
      !query.group || row.group === query.group || row.group.startsWith(`${query.group}/`)
    const wantReviewMd = (query.hasReviewMd ?? '1') === '1'
    let unchecked = 0
    const kept = scored.filter(({ row }) => {
      if (row.repo === self) return true
      if (!inGroup(row)) return false
      if (query.recent === '1' && !row.recent) return false
      if (wantReviewMd && row.reviewMd !== true) {
        if (row.reviewMd === 'unknown') unchecked++
        return false
      }
      return true
    })
    kept.sort(
      (a, b) =>
        b.score - a.score ||
        (b.row.includedIn ?? 0) - (a.row.includedIn ?? 0) ||
        Number(b.row.reviewMd === true) - Number(a.row.reviewMd === true) ||
        a.row.name.localeCompare(b.row.name),
    )
    const selfRow = kept.find(({ row }) => row.repo === self)?.row
    const selfEntry = await readRulesIndex(store.kv, self)
    const fileMatches = q
      ? [
          ...(selfEntry?.reviewMd ? [REVIEW_MD] : []),
          ...(selfEntry?.nested.map((item) => item.path) ?? []),
          ...(selfEntry?.context ?? []),
          ...(selfEntry?.docs ?? []),
        ]
          .filter((path) => path.toLowerCase().includes(q.toLowerCase()))
          .slice(0, 3)
      : []
    const others = kept.filter(({ row }) => row.repo !== self).map(({ row }) => row)
    const usedByTeam = others
      .filter((row) => row.includedIn)
      .toSorted((a, b) => (b.includedIn ?? 0) - (a.includedIn ?? 0))
      .slice(0, 10)
    const used = new Set(usedByTeam.map((row) => row.repo))
    const rest = others.filter((row) => !used.has(row.repo))
    const offset = Number(query.cursor ?? 0)
    const limit = query.limit ?? 30
    const page = rest.slice(offset, offset + limit)
    const slash = q.indexOf('/')
    const jumpTo = slash > 0 ? q.slice(0, slash).toLowerCase() : undefined
    const jumps = jumpTo
      ? rows.filter(
          (row) =>
            row.name.toLowerCase() === jumpTo || repoPathOf(row.repo).toLowerCase() === jumpTo,
        )
      : []
    if (index) background(index.ensure(candidates, { max: 20 }))
    return c.json<PickerReposAnswer>({
      query: q,
      total: candidates.length,
      matching: others.length + (selfRow ? 1 : 0),
      unchecked,
      ...(selfRow &&
        (pickerScore(q, self) > 0 || fileMatches.length) && {
          this: { ...selfRow, ...(fileMatches.length && { fileMatches }) },
        }),
      usedByTeam,
      other: page,
      ...(offset + limit < rest.length && { nextCursor: String(offset + limit) }),
      ...(jumps.length === 1 && jumps[0] && { jump: jumps[0].repo }),
      groups: [...groups]
        .map(([id, count]) => ({ id, count }))
        .toSorted((a, b) => a.id.localeCompare(b.id)),
    })
  })

  app.get('/review-rules/picker/files', async (c) => {
    const query = readQuery(c, pickerFilesQuery)
    const repo = reader(c, query.repo)
    const target = reader(c, query.target)
    if (
      target.forge !== repo.forge ||
      !(target.forge in config.forges) ||
      !(await knownRepo(target))
    )
      throw new HTTPException(404, { message: 'Holtkeeper does not list this repository' })
    const self = repoKey(repo)
    const key = repoKey(target)
    let entry = await readRulesIndex(store.kv, key)
    if ((!entry || Date.parse(entry.checkedAt) === 0) && index) {
      await Promise.race([index.ensure([target], { max: 1 }), Bun.sleep(10_000)])
      entry = await readRulesIndex(store.kv, key)
    }
    const local = key === self
    const directive = (path: string) =>
      directiveOf(local ? { kind: 'local', path } : { kind: 'remote', repo: key, path })
    const q = (query.q ?? '').trim().toLowerCase()
    const rules: PickerFileRow[] = entry
      ? [
          ...(entry.reviewMd
            ? [
                {
                  path: REVIEW_MD,
                  kind: 'review' as const,
                  rules: entry.rules,
                  directive: directive(REVIEW_MD),
                },
              ]
            : []),
          ...entry.nested.map((item) => ({
            path: item.path,
            kind: 'nested-review' as const,
            rules: item.rules,
            appliesTo: `${folderOf(item.path)}/**`,
            directive: directive(item.path),
          })),
          ...entry.context.map((path) => ({
            path,
            kind: 'context' as const,
            directive: directive(path),
          })),
        ]
      : []
    const docs = (entry?.docs ?? [])
      .filter((path) => !q || path.toLowerCase().includes(q))
      .slice(0, 100)
      .map((path): PickerFileRow => ({ path, kind: 'doc', directive: directive(path) }))
    const page = local ? undefined : await store.reviewRules.getFile(key)
    return c.json<PickerFilesAnswer>({
      repo: key,
      name: nameOf(key),
      ...(entry?.head && { ref: entry.head }),
      rules: rules.filter((row) => !q || row.path.toLowerCase().includes(q)),
      docs,
      ...(page?.text.trim() && {
        page: { stored: page.kind === 'page', rules: countRules(page.text) },
      }),
      docsTotal: entry?.docsTotal ?? 0,
    })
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
    const count = await setProposalsStatus(deps, repo, body.ids, body.status, principalOf(c).id)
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
    const files = await pages.repoFiles(repo)
    const page = await pages.pageOf(repo, files)
    const state = await drafts.start(repo, () =>
      writeReviewDraft(agent, {
        current: page.text,
        base: { kind: 'virtual', version: page.stored?.version ?? 0 },
        proposals: own,
        others: files
          .filter((file) => file.kind === 'context')
          .map((file) => ({ label: file.path, text: file.text })),
      }),
    )
    audit(c, 'review-rules.draft', repo, { proposals: own.length })
    return c.json<ReviewDraftState>(state, 202)
  })

  return app
}
