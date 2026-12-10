import type {
  ReviewAssetsView,
  ReviewRulesConventions,
  ReviewRulesLinkView,
  ReviewRulesView,
} from '@holtkeeper/api'
import { type CommitConventions, renderCommitConventions } from '@holtkeeper/commit-conventions'
import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { GitForge, RepoRef } from '@holtkeeper/forge'
import {
  type LinkedRuleFile,
  type RepoRuleFile,
  type ResolvedReviewRules,
  REVIEW_MD,
  ROOT_RULE_FILES,
  linkedLabel,
  parseRuleFile,
  resolveReviewRules,
  ruleFilePaths,
} from '@holtkeeper/rules'
import { defaultReviewAssets, resolveSetting, reviewAssetsSchema } from '@holtkeeper/settings'
import type {
  KvStore,
  ReviewLink,
  ReviewLinkSource,
  Store,
  VirtualReviewFile,
} from '@holtkeeper/store'
import { z } from 'zod'

import { repoKey } from './context.ts'

/** What `readForgeRuleFiles` needs from a forge client. */
type RuleFilesForge = Pick<GitForge, 'readFile' | 'listFiles' | 'headCommit'>

const cachedFiles = z.array(z.object({ path: z.string(), text: z.string() }))

const RULE_FILES_TTL_SECONDS = 7 * 24 * 3600

const rootSeenKey = (repo: string) => `review-rules:root-review-md:${repo}`

/**
 * The rules files of a repository's default branch, parsed (`parseRuleFile`, in `ruleFilePaths`
 * order). Lists the whole tree when the forge can, else reads only the root files. With a head
 * sha and `kv` the texts are kept under that sha for seven days and served from there while the
 * head stays; without a head sha every call reads the forge. With `kv`, whether the root REVIEW.md
 * exists is also kept for `rulesSummaryOf`.
 */
async function readForgeRuleFiles(input: {
  forge: RuleFilesForge
  forgeId: string
  repo: string
  kv?: Pick<KvStore, 'get' | 'set'>
}): Promise<RepoRuleFile[]> {
  const head = await input.forge.headCommit?.(input.repo)
  const key = head && `rules:repo-files:${input.forgeId}:${input.repo}:${head}`
  let texts: { path: string; text: string }[] | undefined
  if (key && input.kv) {
    const cached = cachedFiles.safeParse(await input.kv.get(key))
    if (cached.success) texts = cached.data
  }
  if (!texts) {
    const listed = input.forge.listFiles
      ? (await input.forge.listFiles(input.repo, { recursive: true, ...(head && { ref: head }) }))
          .filter((entry) => entry.type === 'file')
          .map((entry) => entry.path)
      : [...ROOT_RULE_FILES]
    const paths = ruleFilePaths(listed)
    const read = await Promise.all(
      paths.map((path) => input.forge.readFile(input.repo, path, head)),
    )
    texts = paths.flatMap((path, index) => {
      const text = read[index]
      return text?.trim() ? [{ path, text }] : []
    })
    if (key && input.kv) await input.kv.set(key, texts, RULE_FILES_TTL_SECONDS)
  }
  await input.kv?.set(
    rootSeenKey(`${input.forgeId}:${input.repo}`),
    texts.some((file) => file.path === REVIEW_MD),
    RULE_FILES_TTL_SECONDS,
  )
  return texts.flatMap(({ path, text }) => {
    const parsed = parseRuleFile(path, text)
    return parsed ? [parsed] : []
  })
}

const LINKED_TTL_SECONDS = 10 * 60

/** Parses `forge:path`; `undefined` for anything else. */
export function repoRefOf(value: string): RepoRef | undefined {
  const separator = value.indexOf(':')
  if (separator < 1 || separator === value.length - 1) return undefined
  return { forge: value.slice(0, separator), path: value.slice(separator + 1) }
}

/** What `reviewRulesService` needs. */
export interface ReviewRulesDeps {
  store: Pick<Store, 'reviewRules' | 'settings'> & Partial<Pick<Store, 'kv'>>
  config: Pick<HoltkeeperConfig, 'forges'>
  now: () => Date
  /** Commit conventions of a repository; without it the Rules tab shows none. */
  conventions?: (repo: RepoRef) => Promise<CommitConventions>
}

/** The review rules of repositories: virtual and linked files on top of the repository's own. */
export interface ReviewRulesService {
  /** The repository's rules files at its default branch (`readForgeRuleFiles`); `[]` when unreadable. */
  repoFiles(repo: RepoRef): Promise<RepoRuleFile[]>
  /** Links of `repo` with their text read (`missing`/`unreadable` instead of throwing). */
  linked(repo: RepoRef): Promise<LinkedRuleFile[]>
  /**
   * What the review bot reads for a merge request touching `files`. With `canReadSource`, linked
   * files of source repositories it refuses are left out.
   */
  resolveForReview(
    repo: RepoRef,
    request: {
      repoFiles: readonly RepoRuleFile[]
      files?: readonly string[]
      canReadSource?: (repo: string) => boolean
    },
  ): Promise<ResolvedReviewRules>
  /** What the Rules tab shows, without `canManage`. */
  view(repo: RepoRef): Promise<Omit<ReviewRulesView, 'canManage'>>
  /** `useVirtual` and the text of the effective root REVIEW.md. */
  effectiveRoot(repo: RepoRef): Promise<{ kind: 'repo' | 'virtual' | 'none'; text: string }>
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

/** `reviewRulesService` over the store, the forges and the KV cache. */
export function reviewRulesService(deps: ReviewRulesDeps): ReviewRulesService {
  const { store, config } = deps
  const forgeOf = (forgeId: string): GitForge | undefined => {
    try {
      return config.forges[forgeId]?.create()
    } catch {
      return undefined
    }
  }

  const repoFiles = async (repo: RepoRef): Promise<RepoRuleFile[]> => {
    const forge = forgeOf(repo.forge)
    if (!forge) return []
    return readForgeRuleFiles({
      forge,
      forgeId: repo.forge,
      repo: repo.path,
      ...(store.kv && { kv: store.kv }),
    }).catch(() => [])
  }

  const readLinkedFile = async (
    source: ReviewLinkSource,
  ): Promise<{ text?: string; status: LinkedRuleFile['status'] }> => {
    const ref = repoRefOf(source.repo)
    const forge = ref && forgeOf(ref.forge)
    if (!ref || !forge || !source.path) return { status: 'unreadable' }
    const key = `review-rules:linked:${source.repo}:${source.path}`
    const cached = z.object({ text: z.string().optional() }).safeParse(await store.kv?.get(key))
    if (cached.success)
      return cached.data.text === undefined
        ? { status: 'missing' }
        : { text: cached.data.text, status: 'ok' }
    try {
      const text = await forge.readFile(ref.path, source.path)
      await store.kv?.set(key, text === undefined ? {} : { text }, LINKED_TTL_SECONDS)
      return text === undefined ? { status: 'missing' } : { text, status: 'ok' }
    } catch {
      return { status: 'unreadable' }
    }
  }

  const linkedOf = async (links: readonly ReviewLink[]): Promise<LinkedRuleFile[]> =>
    Promise.all(
      links.map(async (link): Promise<LinkedRuleFile> => {
        const base = {
          repo: link.source.repo,
          kind: link.source.kind,
          ...(link.source.path && { path: link.source.path }),
        }
        if (link.source.kind === 'virtual') {
          const file = await store.reviewRules.getFile(link.source.repo)
          return file?.text.trim()
            ? { ...base, text: file.text, status: 'ok' }
            : { ...base, status: 'missing' }
        }
        const read = await readLinkedFile(link.source)
        return { ...base, ...read }
      }),
    )

  const linked = async (repo: RepoRef) => linkedOf(await store.reviewRules.links(repoKey(repo)))

  const resolveForReview: ReviewRulesService['resolveForReview'] = async (repo, request) => {
    const [file, links] = await Promise.all([
      store.reviewRules.getFile(repoKey(repo)),
      linked(repo),
    ])
    return resolveReviewRules({
      repoFiles: request.repoFiles,
      ...(request.files && { files: request.files }),
      ...(file && { virtual: { text: file.text } }),
      useVirtual: file?.useVirtual ?? false,
      linked: request.canReadSource
        ? links.filter((link) => request.canReadSource?.(link.repo))
        : links,
    })
  }

  const effectiveRoot: ReviewRulesService['effectiveRoot'] = async (repo) => {
    const [files, file] = await Promise.all([
      repoFiles(repo),
      store.reviewRules.getFile(repoKey(repo)),
    ])
    const real = files.find((item) => item.path === REVIEW_MD)
    if (file?.useVirtual || (!real && file?.text.trim()))
      return file?.text.trim() ? { kind: 'virtual', text: file.text } : { kind: 'none', text: '' }
    return real ? { kind: 'repo', text: real.text } : { kind: 'none', text: '' }
  }

  const conventionsOf = async (repo: RepoRef): Promise<ReviewRulesConventions | undefined> => {
    if (!deps.conventions) return undefined
    const found = await deps.conventions(repo).catch(() => undefined)
    if (!found) return undefined
    return {
      text: renderCommitConventions(found),
      pushRules: found.pushRules,
      ...(found.history && { historyCommits: found.history.commits }),
    }
  }

  const view: ReviewRulesService['view'] = async (repo) => {
    const key = repoKey(repo)
    const forge = forgeOf(repo.forge)
    const urlOf = (path: string) => forge?.fileWebUrl?.(repo.path, path, 'HEAD')
    const [files, file, links, linkedBy, open, assets, conventions] = await Promise.all([
      repoFiles(repo),
      store.reviewRules.getFile(key),
      store.reviewRules.links(key),
      Promise.all([
        store.reviewRules.linkedTo({ repo: key, kind: 'file', path: REVIEW_MD }),
        store.reviewRules.linkedTo({ repo: key, kind: 'virtual' }),
      ]).then((lists) => lists.flat()),
      store.reviewRules.proposals({ repo: key, status: ['open'], limit: 1000 }),
      reviewAssetsOf(store, repo),
      conventionsOf(repo),
    ])
    const read = await linkedOf(links)
    const real = files.find((item) => item.path === REVIEW_MD)
    const useVirtual = file?.useVirtual ?? false
    const virtualText = file?.text.trim()
    const reviewMd =
      useVirtual || (!real && virtualText)
        ? virtualText
          ? 'virtual'
          : 'none'
        : real
          ? 'repo'
          : 'none'
    const linkViews = links.map((link, index): ReviewRulesLinkView => {
      const item = read[index]
      const sourceRef = repoRefOf(link.source.repo)
      const url =
        link.source.kind === 'file' && link.source.path && sourceRef
          ? forgeOf(sourceRef.forge)?.fileWebUrl?.(sourceRef.path, link.source.path, 'HEAD')
          : undefined
      return {
        ...link,
        label: linkedLabel({
          repo: link.source.repo,
          kind: link.source.kind,
          ...(link.source.path && { path: link.source.path }),
        }),
        status: item?.status ?? 'unreadable',
        ...(url && { url }),
      }
    })
    const realUrl = real && urlOf(real.path)
    return {
      repo: key,
      reviewMd,
      ...(real && {
        realFile: { path: real.path, text: real.text, ...(realUrl && { url: realUrl }) },
      }),
      ...(file && { virtual: file satisfies VirtualReviewFile }),
      useVirtual,
      nested: files
        .filter((item) => item.kind === 'review' && item.path !== REVIEW_MD)
        .map((item) => ({ path: item.path, ...(urlOf(item.path) && { url: urlOf(item.path) }) })),
      context: files
        .filter((item) => item.kind === 'context')
        .map((item) => ({ path: item.path, ...(urlOf(item.path) && { url: urlOf(item.path) }) })),
      links: linkViews,
      linkedBy: linkedBy.filter((link) => link.repo !== key),
      openProposals: open.length,
      assets: assets.assets,
      assetsInherited: assets.inherited,
      ...(assets.settingId ? { assetsSettingId: assets.settingId } : {}),
      ...(conventions && { conventions }),
    }
  }

  return { repoFiles, linked, resolveForReview, view, effectiveRoot }
}

/**
 * `rulesSummary` of the repository overview: REVIEW.md source, links and open proposals, from the
 * store only (the root REVIEW.md as last seen by `readForgeRuleFiles`).
 */
export async function rulesSummaryOf(
  store: Pick<Store, 'reviewRules'> & Partial<Pick<Store, 'kv'>>,
  repo: RepoRef,
): Promise<{ reviewMd: 'repo' | 'virtual' | 'none'; links: number; openProposals: number }> {
  const key = repoKey(repo)
  const [file, links, open, seen] = await Promise.all([
    store.reviewRules.getFile(key),
    store.reviewRules.links(key),
    store.reviewRules.proposals({ repo: key, status: ['open'], limit: 1000 }),
    store.kv?.get(rootSeenKey(key)),
  ])
  const real = seen === true
  const virtual = Boolean(file?.text.trim())
  const reviewMd =
    file?.useVirtual || (!real && virtual) ? (virtual ? 'virtual' : 'none') : real ? 'repo' : 'none'
  return { reviewMd, links: links.length, openProposals: open.length }
}

/**
 * Where each repository's root REVIEW.md comes from and its open proposals, as `rulesSummaryOf`
 * says them, with one proposals read for all of them.
 */
export async function rulesStatuses(
  store: Pick<Store, 'reviewRules'> & Partial<Pick<Store, 'kv'>>,
  repos: readonly RepoRef[],
): Promise<Map<string, { source: 'repo' | 'virtual' | 'none'; proposals: number }>> {
  const open = await store.reviewRules.proposals({ status: ['open'], limit: 5000 })
  const counts = new Map<string, number>()
  for (const proposal of open) counts.set(proposal.repo, (counts.get(proposal.repo) ?? 0) + 1)
  const rows = await Promise.all(
    repos.map(async (repo) => {
      const key = repoKey(repo)
      const [file, seen] = await Promise.all([
        store.reviewRules.getFile(key),
        store.kv?.get(rootSeenKey(key)),
      ])
      const real = seen === true
      const virtual = Boolean(file?.text.trim())
      const source: 'repo' | 'virtual' | 'none' =
        file?.useVirtual || (!real && virtual)
          ? virtual
            ? 'virtual'
            : 'none'
          : real
            ? 'repo'
            : 'none'
      return [key, { source, proposals: counts.get(key) ?? 0 }] as const
    }),
  )
  return new Map(rows)
}
