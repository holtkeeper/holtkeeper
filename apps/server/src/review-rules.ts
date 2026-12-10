import type { ReviewAssetsView, RepoRulesSummary } from '@holtkeeper/api'
import type { GitForge, RepoRef } from '@holtkeeper/forge'
import {
  type RepoRuleFile,
  REVIEW_MD,
  ROOT_RULE_FILES,
  countRules,
  docPaths,
  parseRuleFile,
  ruleFilePaths,
} from '@holtkeeper/rules'
import {
  defaultReviewAssets,
  resolveSetting,
  reviewAssetsSchema,
  reviewDefaultsOffSchema,
} from '@holtkeeper/settings'
import type { KvStore, Store } from '@holtkeeper/store'
import { z } from 'zod'

import { repoKey } from './context.ts'

/** What `readForgeRuleFiles` needs from a forge client. */
type RuleFilesForge = Pick<GitForge, 'readFile' | 'listFiles' | 'headCommit'>

const cachedFiles = z.array(z.object({ path: z.string(), text: z.string() }))

const RULE_FILES_TTL_SECONDS = 7 * 24 * 3600
const INDEX_TTL_SECONDS = 30 * 24 * 3600

const rulesIndexSchema = z.object({
  head: z.string().optional(),
  checkedAt: z.string(),
  defaultBranch: z.string().optional(),
  reviewMd: z.boolean(),
  rules: z.number(),
  nested: z.array(z.object({ path: z.string(), rules: z.number() })),
  context: z.array(z.string()),
  docs: z.array(z.string()),
  docsTotal: z.number(),
})

/**
 * What the rules index knows about one repository's default branch: the head it read, whether
 * it has a root REVIEW.md and how many rules it lists, its nested REVIEW.md files, other rules
 * files (context) and up to 200 documents.
 */
export type RepoRulesIndex = z.infer<typeof rulesIndexSchema>

const rulesIndexKey = (repo: string) => `rules:summary:${repo}`

const summaryRowSchema = z.object({
  reviewMd: z.boolean(),
  rules: z.number(),
  docsTotal: z.number(),
  checkedAt: z.string(),
  head: z.string().optional(),
})
const summariesSchema = z.object({ repos: z.record(z.string(), summaryRowSchema) })

/** The part of a repository's rules index entry the picker lists, kept for a whole forge at once. */
export type RulesSummaryRow = z.infer<typeof summaryRowSchema>

const summariesKey = (forge: string) => `rules:summaries:${forge}`

/** Every `RulesSummaryRow` of `forge`, keyed by repository path, read with one kv call. */
export async function readRulesSummaries(
  kv: Pick<KvStore, 'get'> | undefined,
  forge: string,
): Promise<Map<string, RulesSummaryRow>> {
  if (!kv) return new Map()
  const parsed = summariesSchema.safeParse(await kv.get(summariesKey(forge))).data
  return new Map(Object.entries(parsed?.repos ?? {}))
}

type IndexKv = Pick<KvStore, 'get' | 'set'> & Partial<Pick<KvStore, 'compareAndSet'>>

/**
 * Stores `entry` as the rules index entry of `repo` and its row of the forge's summaries
 * (`readRulesSummaries`). The summaries are updated with `compareAndSet` where the store has it,
 * retried a few times; a lost update only leaves the row missing, so the repository is indexed
 * again.
 */
export async function writeRulesIndex(kv: IndexKv, repo: RepoRef, entry: RepoRulesIndex) {
  await kv.set(rulesIndexKey(`${repo.forge}:${repo.path}`), entry, INDEX_TTL_SECONDS)
  const row: RulesSummaryRow = {
    reviewMd: entry.reviewMd,
    rules: entry.rules,
    docsTotal: entry.docsTotal,
    checkedAt: entry.checkedAt,
    ...(entry.head && { head: entry.head }),
  }
  const key = summariesKey(repo.forge)
  for (let attempt = 0; attempt < 5; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- compare-and-set retries
    const raw = await kv.get(key)
    const repos = summariesSchema.safeParse(raw).data?.repos ?? {}
    const next = { repos: { ...repos, [repo.path]: row } }
    if (!kv.compareAndSet) {
      // oxlint-disable-next-line no-await-in-loop -- compare-and-set retries
      await kv.set(key, next, INDEX_TTL_SECONDS)
      return
    }
    // oxlint-disable-next-line no-await-in-loop -- compare-and-set retries
    if (await kv.compareAndSet(key, raw, next, INDEX_TTL_SECONDS)) return
  }
}

/** The stored rules index entry of `repo` (`forge:path`); `undefined` when none is valid. */
export async function readRulesIndex(
  kv: Pick<KvStore, 'get'> | undefined,
  repo: string,
): Promise<RepoRulesIndex | undefined> {
  if (!kv) return undefined
  return rulesIndexSchema.safeParse(await kv.get(rulesIndexKey(repo))).data
}

/**
 * The rules files of a repository's default branch, parsed (`parseRuleFile`, in `ruleFilePaths`
 * order). Lists the whole tree when the forge can, else reads only the root files. With a head
 * sha and `kv` the texts are kept under that sha for seven days and served from there while the
 * head stays; without a head sha every call reads the forge. With `kv` it also writes the
 * repository's rules index entry (`writeRulesIndex`) unless one for the same head is stored.
 */
export async function readForgeRuleFiles(input: {
  forge: RuleFilesForge
  forgeId: string
  repo: string
  kv?: IndexKv
  now?: () => Date
}): Promise<RepoRuleFile[]> {
  const head = await input.forge.headCommit?.(input.repo)
  const key = head && `rules:repo-files:${input.forgeId}:${input.repo}:${head}`
  const indexKey = `${input.forgeId}:${input.repo}`
  let texts: { path: string; text: string }[] | undefined
  if (key && input.kv) {
    const cached = cachedFiles.safeParse(await input.kv.get(key))
    if (cached.success) texts = cached.data
  }
  const indexed = await readRulesIndex(input.kv, indexKey)
  const fresh = Boolean(head && indexed?.head === head)
  const listed =
    (!texts || (input.kv && !fresh)) && input.forge.listFiles
      ? (await input.forge.listFiles(input.repo, { recursive: true, ...(head && { ref: head }) }))
          .filter((entry) => entry.type === 'file')
          .map((entry) => entry.path)
      : undefined
  if (!texts) {
    const paths = ruleFilePaths(listed ?? [...ROOT_RULE_FILES])
    const read = await Promise.all(
      paths.map((path) => input.forge.readFile(input.repo, path, head)),
    )
    texts = paths.flatMap((path, index) => {
      const text = read[index]
      return text?.trim() ? [{ path, text }] : []
    })
    if (key && input.kv) await input.kv.set(key, texts, RULE_FILES_TTL_SECONDS)
  }
  const parsed = texts.flatMap(({ path, text }) => {
    const file = parseRuleFile(path, text)
    return file ? [file] : []
  })
  if (input.kv && !fresh) {
    const root = parsed.find((file) => file.path === REVIEW_MD)
    const docs = docPaths(listed ?? [])
    const entry: RepoRulesIndex = {
      ...(head && { head }),
      checkedAt: (input.now?.() ?? new Date()).toISOString(),
      reviewMd: Boolean(root),
      rules: root ? countRules(root.text) : 0,
      nested: parsed
        .filter((file) => file.kind === 'review' && file.path !== REVIEW_MD)
        .map((file) => ({ path: file.path, rules: countRules(file.text) })),
      context: parsed.filter((file) => file.kind === 'context').map((file) => file.path),
      docs: docs.paths,
      docsTotal: docs.total,
    }
    await writeRulesIndex(input.kv, { forge: input.forgeId, path: input.repo }, entry)
  }
  return parsed
}

/** Parses `forge:path`; `undefined` for anything else. */
export function repoRefOf(value: string): RepoRef | undefined {
  const separator = value.indexOf(':')
  if (separator < 1 || separator === value.length - 1) return undefined
  return { forge: value.slice(0, separator), path: value.slice(separator + 1) }
}

/** The `review.assets` value of `repo`, every field set, and whether it is the organization default. */
export async function reviewAssetsOf(
  store: Pick<Store, 'settings'>,
  repo: RepoRef,
): Promise<{ assets: ReviewAssetsView; inherited: boolean; settingId?: string }> {
  const entry = resolveSetting(await store.settings.list('review.assets'), 'review.assets', repo)
  const parsed = reviewAssetsSchema.safeParse(entry?.value)
  const assets = parsed.success ? parsed.data : defaultReviewAssets
  if (entry?.scope.repos?.length === 1 && entry.scope.repos[0] === repoKey(repo))
    return { assets, inherited: false, settingId: entry.id }
  return { assets, inherited: true }
}

/** Ids of the Holtkeeper defaults turned off for `repo`, from the `review.defaults` setting. */
export async function defaultsOffOf(
  store: Pick<Store, 'settings'>,
  repo: RepoRef,
): Promise<string[]> {
  const entry = resolveSetting(
    await store.settings.list('review.defaults'),
    'review.defaults',
    repo,
  )
  return (reviewDefaultsOffSchema.safeParse(entry?.value ?? {}).data?.off ?? []).map(
    (item) => item.id,
  )
}

/**
 * `rulesSummary` of the repository overview from the store only: whether the page is stored,
 * the root REVIEW.md as last indexed, includes of other repositories, open suggestions and
 * defaults turned off.
 */
export async function rulesSummaryOf(
  store: Pick<Store, 'reviewRules' | 'settings'> & Partial<Pick<Store, 'kv'>>,
  repo: RepoRef,
): Promise<RepoRulesSummary> {
  const key = repoKey(repo)
  const [file, links, open, indexed, off] = await Promise.all([
    store.reviewRules.getFile(key),
    store.reviewRules.links(key),
    store.reviewRules.proposals({ repo: key, status: ['open'], limit: 1000 }),
    readRulesIndex(store.kv, key),
    defaultsOffOf(store, repo),
  ])
  return {
    page: file?.kind === 'page' ? 'stored' : 'computed',
    reviewMd: indexed?.reviewMd ?? false,
    includes: links.length,
    openProposals: open.length,
    defaultsOff: off.length,
  }
}

/**
 * Whether each repository's rules page is stored, whether it has a root REVIEW.md as last
 * indexed and its open suggestions, with one proposals read for all of them.
 */
export async function rulesStatuses(
  store: Pick<Store, 'reviewRules'> & Partial<Pick<Store, 'kv'>>,
  repos: readonly RepoRef[],
): Promise<Map<string, { page: 'stored' | 'computed'; reviewMd: boolean; proposals: number }>> {
  const open = await store.reviewRules.proposals({ status: ['open'], limit: 5000 })
  const counts = new Map<string, number>()
  for (const proposal of open) counts.set(proposal.repo, (counts.get(proposal.repo) ?? 0) + 1)
  const rows = await Promise.all(
    repos.map(async (repo) => {
      const key = repoKey(repo)
      const [file, indexed] = await Promise.all([
        store.reviewRules.getFile(key),
        readRulesIndex(store.kv, key),
      ])
      return [
        key,
        {
          page: file?.kind === 'page' ? ('stored' as const) : ('computed' as const),
          reviewMd: indexed?.reviewMd ?? false,
          proposals: counts.get(key) ?? 0,
        },
      ] as const
    }),
  )
  return new Map(rows)
}

/**
 * The repositories (`forge:path`) among `repos` without any review rules: no saved rules page (or
 * an empty one), no includes, and an index that saw no REVIEW.md or other rules files. A
 * repository never indexed is left out, since its files are unknown.
 */
export async function reposWithoutRules(
  store: Pick<Store, 'reviewRules'> & Partial<Pick<Store, 'kv'>>,
  repos: readonly RepoRef[],
): Promise<string[]> {
  const rows = await Promise.all(
    repos.map(async (repo) => {
      const key = repoKey(repo)
      const [file, links, indexed] = await Promise.all([
        store.reviewRules.getFile(key),
        store.reviewRules.links(key),
        readRulesIndex(store.kv, key),
      ])
      const empty =
        (file?.kind !== 'page' || !file.text.trim()) &&
        !links.length &&
        indexed !== undefined &&
        !indexed.reviewMd &&
        indexed.rules === 0 &&
        !indexed.nested.length
      return empty ? key : undefined
    }),
  )
  return rows.filter((key) => key !== undefined)
}
