import { ticketKeys } from '@holtkeeper/commit-conventions'
import type { CommitRecord, DiffFile, GitForge, Pipeline, RepoRef } from '@holtkeeper/forge'

import { isRangeNoise } from './range.ts'
import { normalizeMessage } from './sections.ts'
import type { ReleaseSettings } from './settings.ts'
import type { PipelineState, ReleaseCommit, ReleaseFacts, ReleaseStage } from './types.ts'
import { latestVersion, versionTags } from './version.ts'

/** Commits read per range; the board counts at most this many. */
export const commitCap = 300

const TAGS = 100
const TAG_MAX = 3200

/** A forge commit in the shape the release assistant uses. */
export const toReleaseCommit = (commit: CommitRecord): ReleaseCommit => {
  const newline = commit.message.indexOf('\n')
  return {
    sha: commit.sha,
    parents: commit.parents,
    author: { name: commit.authorName, email: commit.authorEmail },
    date: commit.authoredAt,
    subject: commit.title,
    body: newline === -1 ? '' : commit.message.slice(newline + 1).trim(),
  }
}

const toPipeline = (pipeline: Pipeline | undefined): PipelineState | undefined =>
  pipeline
    ? { id: pipeline.id, status: pipeline.status, sha: pipeline.sha, webUrl: pipeline.webUrl }
    : undefined

const sameReleaseSubject = (a: ReleaseCommit, b: ReleaseCommit): boolean => {
  const normA = normalizeMessage(a.subject)
  const normB = normalizeMessage(b.subject)
  if (normA && normA === normB) return true
  const keysA = ticketKeys(`${a.subject}\n${a.body}`)
  if (keysA.length === 0) return false
  const keysB = new Set(ticketKeys(`${b.subject}\n${b.body}`))
  return (
    keysA.some((key) => keysB.has(key)) &&
    a.author.email !== '' &&
    a.author.email.toLowerCase() === b.author.email.toLowerCase()
  )
}

const codeIdenticalToOrigin = async (
  forge: GitForge,
  repo: RepoRef,
  originRef: string,
  candidateSha: string,
): Promise<boolean> => {
  if (!forge.compareCommits) return false
  try {
    const files: readonly DiffFile[] = await forge.compareCommits(
      repo.path,
      originRef,
      candidateSha,
    )
    return files.every((file) => {
      const path = file.status === 'deleted' ? file.oldPath : file.newPath
      return isRangeNoise(path)
    })
  } catch {
    return false
  }
}

export async function trimDivergedOriginCommits(options: {
  forge: GitForge
  repo: RepoRef
  from: string
  commits: readonly ReleaseCommit[]
  capped: boolean
}): Promise<ReleaseCommit[]> {
  const { forge, repo, from, commits, capped } = options
  if (capped || commits.length === 0 || !forge.listCommits) return [...commits]
  const shas = new Set(commits.map((commit) => commit.sha))
  const boundary = commits.filter((commit) => commit.parents.every((parent) => !shas.has(parent)))
  if (
    boundary.some((commit) =>
      commit.parents.some((parent) => parent === from || parent.startsWith(from)),
    )
  ) {
    return [...commits]
  }
  const reverse = await forge
    .listCommits(repo.path, { ref: from, since: commits[0]!.sha, limit: 10 })
    .catch(() => [])
  if (reverse.length === 0) return [...commits]
  const reverseCommits = reverse.map(toReleaseCommit)
  const trimmed = [...commits]
  while (trimmed.length > 0) {
    const oldest = trimmed.at(-1)!
    const matchedByMeta = reverseCommits.some((origin) => sameReleaseSubject(oldest, origin))
    // oxlint-disable-next-line no-await-in-loop -- checks at most 1-2 diverged boundary commits
    const matched = matchedByMeta || (await codeIdenticalToOrigin(forge, repo, from, oldest.sha))
    if (!matched) break
    trimmed.pop()
  }
  return trimmed
}

/** Thrown when a forge lacks the reads the release assistant needs. */
export class UnsupportedForgeError extends Error {
  constructor(operation: string) {
    super(`the forge cannot ${operation}`)
    this.name = 'UnsupportedForgeError'
  }
}

export interface CollectFactsOptions {
  forge: GitForge
  repo: RepoRef
  settings: ReleaseSettings
}

/**
 * Reads what the release flow needs from the forge: branch heads, version tags (more pages while
 * none of the newest is a version), commits waiting
 * on the source and target branches (at most `commitCap` each), the open and the last merged
 * release merge request and latest pipelines.
 */
export async function collectFacts({
  forge,
  repo,
  settings,
}: CollectFactsOptions): Promise<ReleaseFacts> {
  if (!forge.listCommits) throw new UnsupportedForgeError('list commits')
  const listCommits = forge.listCommits.bind(forge)
  const repository = await forge.getRepository(repo.path)
  const targetName = settings.flow.target ?? repository.defaultBranch
  const mergeRequestMode = settings.flow.mode === 'merge-request'
  const sourceName = settings.flow.source

  const head = async (ref: string) => {
    try {
      return (await listCommits(repo.path, { ref, limit: 1 }))[0]
    } catch {
      return undefined
    }
  }
  const latestPipeline = async (ref: string) =>
    toPipeline((await forge.listPipelines(repo.path, { ref }).catch(() => []))[0])

  const readTags = async () => {
    if (!forge.listTags) return []
    for (let limit = TAGS; ; limit *= 2) {
      // oxlint-disable-next-line no-await-in-loop -- a page doubles only while no version is found
      const tags = await forge.listTags(repo.path, { limit })
      if (
        tags.length < limit ||
        limit >= TAG_MAX ||
        latestVersion(settings, versionTags(settings, tags))
      )
        return tags
    }
  }

  const [targetHead, sourceHead, tags] = await Promise.all([
    head(targetName),
    mergeRequestMode && sourceName !== targetName ? head(sourceName) : undefined,
    readTags(),
  ])
  if (!targetHead) throw new Error(`branch ${targetName} does not exist`)
  const versions = versionTags(settings, tags)
  const latest = latestVersion(settings, versions)

  const range = async (ref: string, since: string | undefined) => {
    const list = await listCommits(repo.path, {
      ref,
      ...(since ? { since } : {}),
      limit: commitCap + 1,
    })
    const capped = list.length > commitCap
    const rawCommits = list.slice(0, commitCap).map(toReleaseCommit)
    const commits =
      since && !capped
        ? await trimDivergedOriginCommits({ forge, repo, from: since, commits: rawCommits, capped })
        : rawCommits
    return {
      commits,
      capped,
    }
  }

  const [unreleased, ahead, request, mergedList, targetPipeline, sourcePipeline] =
    await Promise.all([
      latest?.sha === targetHead.sha
        ? { commits: [], capped: false }
        : range(targetName, latest?.sha),
      sourceHead ? range(sourceName, targetName) : { commits: [], capped: false },
      sourceHead
        ? forge.findMergeRequest(repo.path, {
            sourceBranch: sourceName,
            targetBranch: targetName,
            state: 'open',
          })
        : undefined,
      sourceHead && forge.listMergeRequests
        ? forge.listMergeRequests(repo.path, {
            state: 'merged',
            targetBranch: targetName,
            limit: 20,
          })
        : [],
      latestPipeline(targetName),
      sourceHead ? latestPipeline(sourceName) : undefined,
    ])

  const releasedAt = latest?.date ? Date.parse(latest.date) : undefined
  const mergedRecord = mergedList
    .filter((mr) => mr.sourceBranch === sourceName && mr.mergedAt)
    .toSorted((a, b) => (b.mergedAt ?? '').localeCompare(a.mergedAt ?? ''))
    .find(
      (mr) =>
        unreleased.commits.length > 0 &&
        (releasedAt === undefined || Date.parse(mr.mergedAt ?? '') > releasedAt),
    )
  const merged = mergedRecord
    ? {
        id: mergedRecord.id,
        title: mergedRecord.title,
        description: mergedRecord.description,
        sourceBranch: mergedRecord.sourceBranch,
        targetBranch: mergedRecord.targetBranch,
        state: mergedRecord.state,
        draft: mergedRecord.draft,
        labels: mergedRecord.labels,
        author: mergedRecord.author,
        webUrl: mergedRecord.webUrl,
        ...(mergedRecord.mergedAt ? { mergedAt: mergedRecord.mergedAt } : {}),
      }
    : undefined

  const target = { name: targetName, sha: targetHead.sha, date: targetHead.authoredAt }
  return {
    repo,
    webUrl: repository.webUrl,
    defaultBranch: repository.defaultBranch,
    target,
    ...(sourceHead
      ? { source: { name: sourceName, sha: sourceHead.sha, date: sourceHead.authoredAt } }
      : {}),
    versions,
    ...(latest ? { latest } : {}),
    ahead: ahead.commits,
    aheadCapped: ahead.capped,
    unreleased: unreleased.commits,
    unreleasedCapped: unreleased.capped,
    ...(request ? { request } : {}),
    ...(merged ? { merged } : {}),
    pipelines: {
      ...(sourcePipeline ? { source: sourcePipeline } : {}),
      ...(targetPipeline ? { target: targetPipeline } : {}),
    },
  }
}

/** The most advanced pending step of a repository; see `ReleaseStage`. */
export function releaseStage(settings: ReleaseSettings, facts: ReleaseFacts): ReleaseStage {
  if (settings.flow.mode === 'external') return 'external'
  if (facts.unreleased.length > 0) return 'awaiting-version'
  if (facts.request) return 'proposed'
  if (facts.ahead.length > 0) return 'candidate'
  return facts.latest ? 'released' : 'idle'
}
