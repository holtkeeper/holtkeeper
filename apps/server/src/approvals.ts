import {
  APPROVALS_MD,
  type ApprovalsConfig,
  defaultApprovalsConfig,
  parseApprovalsMd,
} from '@holtkeeper/approvals'
import type { GitForge, RepoRef } from '@holtkeeper/forge'
import type { Store, VirtualApprovalsFile } from '@holtkeeper/store'
import { z } from 'zod'

import { type ServerDeps, repoKey } from './context.ts'

const REPO_FILE_TTL_SECONDS = 5 * 60
const BANNER_TTL_SECONDS = 365 * 86_400

/** Where the APPROVALS.md auto-approve follows comes from. */
type ApprovalsSource = 'repo' | 'virtual' | 'none'

/** The APPROVALS.md that applies to a repository, parsed. */
export interface EffectiveApprovals {
  source: ApprovalsSource
  text: string
  config: ApprovalsConfig
  /** The stored virtual file, also when a real one wins. */
  virtual?: VirtualApprovalsFile
  /** Reading the repository's own file failed (not a missing file): what applies is unknown. */
  unreadable?: true
}

type ApprovalsDeps = Pick<ServerDeps, 'config'> & {
  store: Pick<Store, 'approvals'> & Partial<Pick<Store, 'kv'>>
}

const cachedText = z.object({ text: z.string().optional() })

/**
 * The root APPROVALS.md of the repository's default branch; `text` is absent when there is none,
 * `failed` when the forge could not be asked or the read failed. Found and missing files are kept
 * five minutes in the KV store.
 */
async function repoApprovalsText(
  deps: ApprovalsDeps,
  repo: RepoRef,
): Promise<{ text?: string; failed?: true }> {
  const key = `approvals:repo-file:${repoKey(repo)}`
  const cached = cachedText.safeParse(await deps.store.kv?.get(key))
  if (cached.success) return cached.data.text === undefined ? {} : { text: cached.data.text }
  let forge: GitForge | undefined
  try {
    forge = deps.config.forges[repo.forge]?.create()
  } catch {
    forge = undefined
  }
  if (!forge) return { failed: true }
  let text: string | undefined
  try {
    text = await forge.readFile(repo.path, APPROVALS_MD)
  } catch {
    return { failed: true }
  }
  await deps.store.kv?.set(key, text === undefined ? {} : { text }, REPO_FILE_TTL_SECONDS)
  return text === undefined ? {} : { text }
}

/**
 * The APPROVALS.md auto-approve follows for `repo`: a real file at the repository root wins,
 * else the virtual one, else the defaults (everything off). When the real file could not be read
 * the fallback is returned with `unreadable`.
 */
export async function effectiveApprovals(
  deps: ApprovalsDeps,
  repo: RepoRef,
): Promise<EffectiveApprovals> {
  const [repoFile, virtual] = await Promise.all([
    repoApprovalsText(deps, repo),
    deps.store.approvals.getFile(repoKey(repo)),
  ])
  const repoText = repoFile.text
  const base = {
    ...(virtual && { virtual }),
    ...(repoFile.failed && { unreadable: true as const }),
  }
  if (repoText !== undefined)
    return { source: 'repo', text: repoText, config: parseApprovalsMd(repoText), ...base }
  if (virtual)
    return {
      source: 'virtual',
      text: virtual.text,
      config: parseApprovalsMd(virtual.text),
      ...base,
    }
  return { source: 'none', text: '', config: defaultApprovalsConfig(), ...base }
}

/** Forgets the cached repository APPROVALS.md, so the next read asks the forge. */
export async function forgetRepoApprovals(deps: ApprovalsDeps, repo: RepoRef): Promise<void> {
  await deps.store.kv?.delete(`approvals:repo-file:${repoKey(repo)}`)
}

/** Whether auto-approve was set up: a real or virtual APPROVALS.md with a switch on. */
export const isConfigured = (approvals: EffectiveApprovals) =>
  approvals.source !== 'none' &&
  (approvals.config.release.enabled ||
    approvals.config.rules.enabled ||
    Boolean(approvals.config.rules.approveAll) ||
    approvals.config.rules.text.trim().length > 0)

const bannerKey = (repo: RepoRef) => `approvals:banner-hidden:${repoKey(repo)}`

/** Whether a maintainer hid the "Set up auto-approve" banner of `repo`. */
export async function bannerHidden(
  deps: { store: Partial<Pick<Store, 'kv'>> },
  repo: RepoRef,
): Promise<boolean> {
  return (await deps.store.kv?.get(bannerKey(repo))) === true
}

/** Hides or shows the "Set up auto-approve" banner of `repo` again. */
export async function setBannerHidden(
  deps: { store: Partial<Pick<Store, 'kv'>> },
  repo: RepoRef,
  hidden: boolean,
): Promise<void> {
  if (hidden) await deps.store.kv?.set(bannerKey(repo), true, BANNER_TTL_SECONDS)
  else await deps.store.kv?.delete(bannerKey(repo))
}

const bannerNotesKey = (repo: RepoRef) => `approvals:banner-notes:${repoKey(repo)}`
const MAX_BANNER_NOTES = 50

/** Merge requests of `repo` that got the "Set up auto-approve" banner, newest first. */
export async function bannerMergeRequests(
  deps: { store: Partial<Pick<Store, 'kv'>> },
  repo: RepoRef,
): Promise<number[]> {
  const stored = await deps.store.kv?.get(bannerNotesKey(repo))
  return Array.isArray(stored)
    ? stored.filter((each): each is number => Number.isInteger(each) && each > 0)
    : []
}

/** Remembers that merge request `mergeRequest` of `repo` got the banner, so it can be edited later. */
export async function rememberBannerMergeRequest(
  deps: { store: Partial<Pick<Store, 'kv'>> },
  repo: RepoRef,
  mergeRequest: number,
): Promise<void> {
  const known = await bannerMergeRequests(deps, repo)
  if (known[0] === mergeRequest) return
  const next = [mergeRequest, ...known.filter((each) => each !== mergeRequest)].slice(
    0,
    MAX_BANNER_NOTES,
  )
  await deps.store.kv?.set(bannerNotesKey(repo), next, BANNER_TTL_SECONDS)
}
