import { tmpdir } from 'node:os'

import type { Agent } from '@holtkeeper/agent'
import { blockedHits } from '@holtkeeper/approvals'
import type { DiffFile, GitForge, MergeRequest, RepoRef } from '@holtkeeper/forge'
import {
  RELEASE_COMMIT_CAP,
  type ReleaseMergeRequest,
  newTagUrl,
  outsideCodeOf,
  releaseMergeRequests,
  suggestVersion,
  tagStyleOf,
} from '@holtkeeper/release'
import type { AnalysisStore } from '@holtkeeper/store'
import { z } from 'zod'

import { runTracked } from './agent.ts'
import { hintedButton } from './buttons.ts'
import { isOurNote, markerOf } from './dedupe.ts'
import { collapsed } from './format.ts'
import { isDismissedFinding, isFixedFinding } from './format.ts'
import type { ReviewMessages } from './messages.ts'
import { reviewRef } from './pipeline.ts'
import type { ReleaseOverview } from './release-schema.ts'
import { type ReviewUsage, reviewDataSchema } from './schema.ts'

/** Marks the release overview note, so a later run edits it instead of posting another. */
export const RELEASE_MARKER = '<!-- holtkeeper:release -->'

const DETAILED_CAP = 40

/** What `buildReleaseOverview` reads. */
export interface ReleaseOverviewInput {
  forge: GitForge
  repo: RepoRef
  mr: MergeRequest & { headSha: string }
  /** Past reviews, to tell which merge requests inside were reviewed. */
  analyses?: AnalysisStore
  /** The repository's default branch; the new-tag link points at it. */
  defaultBranch: string
  /** Web URL of the repository, for the new-tag link. */
  webUrl?: string
  /** Blocked path globs of the repository's APPROVALS.md. */
  blocked: readonly string[]
  botUsername?: string
  /** Open critical vulnerabilities of the repository; `undefined` when unknown. */
  criticalVulnerabilities?: () => Promise<number | undefined>
  /**
   * The public API changes between the release's base commit and its head checkout, as the review
   * prompt section (`ReviewAnalyzerDeps.apiChangesFor`); its change lines become `apiChanges`.
   */
  apiChanges?: (baseSha: string, files: readonly string[]) => Promise<string | undefined>
  log?: (line: string) => void
}

/** At most this many public API changes are listed. */
const API_CHANGES_SHOWN = 5

/** The change lines of an API changes section, without their `file:line` references. */
const apiChangeLines = (section: string | undefined) =>
  (section ?? '')
    .split('\n')
    .filter((line) => /^\s*[-*] /.test(line))
    .map((line) =>
      line
        .replace(/^\s*[-*] /, '')
        .replace(/\s*\([^()]*:\d+\)\s*$/, '')
        .trim(),
    )
    .filter(Boolean)
    .slice(0, API_CHANGES_SHOWN)

const pipelineState = (status: string | undefined): ReleaseOverview['pipeline'] => {
  if (!status) return 'none'
  if (status === 'success') return 'success'
  if (status === 'failed' || status === 'canceled') return 'failed'
  return 'running'
}

const lineCounts = (files: readonly DiffFile[]) => {
  let additions = 0
  let deletions = 0
  for (const file of files)
    for (const line of file.diff.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) additions += 1
      else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
    }
  return { additions, deletions }
}

const pathsOf = (files: readonly DiffFile[]) => [
  ...new Set(files.flatMap((file) => [file.oldPath, file.newPath]).filter(Boolean)),
]

async function reviewedIds(analyses: AnalysisStore | undefined, repo: RepoRef) {
  const reviewed = new Set<string>()
  if (!analyses) return reviewed
  const records = await analyses.list({ repo, kind: 'review', limit: 500 }).catch(() => [])
  for (const record of records) {
    const data = reviewDataSchema.safeParse(record.data)
    if (data.success && (data.data.mode === 'full' || data.data.mode === 'incremental'))
      reviewed.add(record.ref ?? '')
  }
  return reviewed
}

/** Holtkeeper finding threads of merge request `id` that are still open. */
export async function openFindingsOf(
  forge: Pick<GitForge, 'listDiscussions'>,
  repo: string,
  id: number,
  botUsername?: string,
): Promise<number> {
  if (!forge.listDiscussions) return 0
  const discussions = await forge.listDiscussions(repo, id)
  return discussions.filter((discussion) => {
    const first = discussion.notes[0]
    return (
      first !== undefined &&
      discussion.resolvable &&
      !discussion.resolved &&
      Boolean(markerOf(first.body)) &&
      isOurNote(first, botUsername) &&
      !isFixedFinding(first.body) &&
      !isDismissedFinding(first.body)
    )
  }).length
}

async function inBatches<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>) {
  const results: R[] = []
  for (let index = 0; index < items.length; index += size)
    // oxlint-disable-next-line no-await-in-loop -- a few requests at a time
    results.push(...(await Promise.all(items.slice(index, index + size).map(run))))
  return results
}

/**
 * Everything a release overview shows, read from the forge and the stored reviews: the merge
 * requests the release brings (`releaseMergeRequests`) with their size, review and open findings
 * (the first 40 in detail), the suggested version over the newest version tag in the repository's
 * tag style, the new-tag link on the default branch, the head pipeline, changes outside code, and
 * the blocked paths the release touches. Reads that fail leave their part empty and are listed in
 * `unchecked` when auto-approve depends on them.
 */
export async function buildReleaseOverview(
  input: ReleaseOverviewInput,
): Promise<{ overview: ReleaseOverview; descriptions: Map<number, string> }> {
  const { forge, repo, mr } = input
  const warn = (what: string) => (error: unknown) => {
    input.log?.(
      `release overview: ${what} failed: ${error instanceof Error ? error.message : String(error)}`,
    )
    return undefined
  }
  const [found, tags, pipelines, diff, reviewed, critical] = await Promise.all([
    releaseMergeRequests(forge, repo, { source: mr.sourceBranch, target: mr.targetBranch }).catch(
      warn('listing merge requests'),
    ),
    forge.listTags ? forge.listTags(repo.path, { limit: 100 }).catch(warn('listing tags')) : [],
    forge.listPipelines(repo.path, { sha: mr.headSha }).catch(warn('reading pipelines')),
    forge.getMergeRequestDiff?.(repo.path, mr.id).catch(warn('reading the diff')),
    reviewedIds(input.analyses, repo),
    input.criticalVulnerabilities?.().catch(warn('reading vulnerabilities')),
  ])
  const inner: readonly ReleaseMergeRequest[] = found?.mergeRequests ?? []
  const detailed = await inBatches(inner.slice(0, DETAILED_CAP), 5, async (item) => {
    const [itemDiff, open] = await Promise.all([
      forge.getMergeRequestDiff?.(repo.path, item.id).catch(() => undefined),
      openFindingsOf(forge, repo.path, item.id, input.botUsername).catch(() => undefined),
    ])
    return { id: item.id, open, ...(itemDiff && lineCounts(itemDiff.files)) }
  })
  const unchecked: NonNullable<ReleaseOverview['unchecked']> = [
    ...(!found || found.capped ? (['mergeRequests'] as const) : []),
    ...(inner.length > DETAILED_CAP || detailed.some((item) => item.open === undefined)
      ? (['findings'] as const)
      : []),
    ...(diff ? [] : (['paths'] as const)),
  ]
  const details = new Map(detailed.map((item) => [item.id, item]))
  const style = tagStyleOf(tags ?? [])
  const suggestion = suggestVersion(style.latest?.version, inner)
  const tag = `${style.prefix}${suggestion.version}`
  const files = diff?.files ?? []
  const paths = pathsOf(files)
  const api =
    input.apiChanges && diff?.refs.baseSha
      ? apiChangeLines(
          await input.apiChanges(diff.refs.baseSha, paths).catch(warn('reading API changes')),
        )
      : []
  const descriptions = new Map(inner.map((item) => [item.id, item.description]))
  const overview: ReleaseOverview = {
    source: mr.sourceBranch,
    target: mr.targetBranch,
    version: suggestion.version,
    tag,
    bump: suggestion.bump,
    counts: {
      features: suggestion.features,
      fixes: suggestion.fixes,
      internal: suggestion.internal,
      breaking: suggestion.breaking,
    },
    ...(style.latest && {
      latest: { tag: style.latest.tag, ...(style.latest.at && { at: style.latest.at }) },
    }),
    ...(input.webUrl && { tagUrl: newTagUrl(input.webUrl, input.defaultBranch, tag) }),
    pipeline: pipelineState(pipelines?.[0]?.status),
    mergeRequests: inner.map((item) => {
      const detail = details.get(item.id)
      return {
        id: item.id,
        title: item.title,
        webUrl: item.webUrl,
        group: item.group,
        breaking: item.breaking,
        tickets: item.tickets,
        ...(detail?.additions !== undefined && { additions: detail.additions }),
        ...(detail?.deletions !== undefined && { deletions: detail.deletions }),
        reviewed: reviewed.has(reviewRef(item.id)),
        openFindings: detail?.open ?? 0,
      }
    }),
    commitsCapped: found?.capped ?? false,
    ...(critical !== undefined && { criticalVulnerabilities: critical }),
    outside: outsideCodeOf(files),
    ...(api.length && { apiChanges: api }),
    blockedPaths: blockedHits(paths, input.blocked),
    paths,
    ...(unchecked.length && { unchecked }),
  }
  return { overview, descriptions }
}

/** The AI-written parts of a release overview. */
export interface ReleaseTexts {
  /** Two sentences on what changes for the people who use the product. */
  users: string
  /** Markdown release notes. */
  notes: string
}

const textsSchema = z.object({ users: z.string(), notes: z.string() })

/**
 * The two-sentence user summary and the draft release notes of `overview`, in `language`, from one
 * `fast` call; `undefined` when the call failed or the release brings nothing.
 */
export async function releaseTexts(options: {
  agent: Agent
  overview: ReleaseOverview
  descriptions: ReadonlyMap<number, string>
  language?: string
  dir?: string
  usage: ReviewUsage
  log?: (line: string) => void
  signal?: AbortSignal
}): Promise<ReleaseTexts | undefined> {
  const { overview } = options
  if (!overview.mergeRequests.length) return undefined
  const changes = overview.mergeRequests
    .map((item) =>
      [
        `- !${item.id} [${item.group}${item.breaking ? ', breaking' : ''}]${item.tickets.length ? ` (${item.tickets.join(', ')})` : ''}: ${item.title}`,
        (options.descriptions.get(item.id) ?? '').replace(/\s+/g, ' ').trim().slice(0, 400),
      ]
        .filter(Boolean)
        .join('\n  '),
    )
    .join('\n')
  const outside = [
    ...overview.outside.dependencies.map((dep) => `- dependency ${dep.change}: ${dep.name}`),
    ...overview.outside.envVars.map((env) => `- new env variable ${env.name}`),
    ...overview.outside.migrations.map((path) => `- migration ${path}`),
  ].join('\n')
  try {
    const result = await runTracked(
      options.agent,
      {
        dir: options.dir ?? tmpdir(),
        system: [
          'You write the texts of a release merge request from the merge requests it ships.',
          '`users`: exactly two plain sentences on what changes for the people who use the product. Mention internal changes only when nothing else changes. No markdown, no references.',
          '`notes`: Markdown release notes ready for a changelog: `### Features`, `### Fixes`, `### Internal` headings (only those with entries), one short bullet per change, task keys in parentheses when known. No preamble.',
          `Write both in ${options.language ?? 'English'}. Never name people.`,
        ].join('\n'),
        prompt: [
          `Release ${overview.tag}.`,
          `Merge requests:\n${changes}`,
          ...(outside ? [`Changes outside code:\n${outside}`] : []),
        ].join('\n\n'),
        capabilities: [],
        output: textsSchema,
        taskKind: 'review',
        phase: 'release',
        tier: 'fast',
        maxTurns: 1,
        ...(options.signal && { signal: options.signal }),
      },
      options.usage,
      { label: 'release texts', log: options.log },
    )
    const users = result.output?.users.trim()
    const notes = result.output?.notes.trim()
    return users && notes ? { users, notes } : undefined
  } catch (error) {
    options.signal?.throwIfAborted()
    options.log?.(`release texts failed: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

/** Where the images of the release overview are served. */
export interface ReleaseImages {
  /** The summary badge. */
  badge(input: { version: string; mergeRequests: number; tasks: number; reviewed: number }): string
  /** The Create tag button for `tag`. */
  tagButton(tag: string): string
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** `text` in a code block of `language` whose fence is longer than any backtick run inside. */
const fence = (text: string, language: string) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length))
  const ticks = '`'.repeat(longest + 1)
  return `${ticks}${language}\n${text}\n${ticks}`
}

const daysSince = (at: string | undefined, now: Date) =>
  at ? Math.max(0, Math.floor((now.getTime() - Date.parse(at)) / 86_400_000)) : undefined

const mrRef = (item: ReleaseOverview['mergeRequests'][number]) => `[!${item.id}](${item.webUrl})`

const sizeOf = (item: ReleaseOverview['mergeRequests'][number]) =>
  item.additions === undefined ? '' : ` \`+${item.additions} −${item.deletions ?? 0}\``

const ticketsOf = (item: ReleaseOverview['mergeRequests'][number]) =>
  item.tickets
    .map((key) => {
      const url = item.ticketUrls?.[key]
      return url && /^https?:\/\//.test(url) ? `[${key}](${url})` : key
    })
    .join(', ')

/** Distinct tasks the merge requests of `overview` name. */
export const taskCount = (overview: ReleaseOverview) =>
  new Set(overview.mergeRequests.flatMap((item) => item.tickets)).size

/**
 * The release overview note, short: summary badge (or its text, linked to the merge request's
 * commits when `mergeRequestUrl` is given) with the branches, last tag and pipeline on the line
 * under it, why the version with the Create tag button under it (its hint, naming the target
 * branch, on the line under the button), what changes for users and what to check before merging
 * (collapsed to "all checks pass" when nothing needs attention). Collapsed: the tasks and merge
 * requests by group (task links when the tracker gave them, the merge request and its size), the
 * changes outside code (dependencies, env variables, migrations with the tables they add, package
 * API changes) and the draft notes as a markdown code block to copy. Every fixed text comes from
 * `messages`. Starts with `RELEASE_MARKER`.
 */
export function releaseOverviewNote(input: {
  overview: ReleaseOverview
  texts?: ReleaseTexts
  messages: ReviewMessages
  images?: ReleaseImages
  mergeRequestUrl?: string
  now: Date
}): string {
  const { overview, messages, images } = input
  const { t } = messages
  const total = overview.mergeRequests.length
  const reviewed = overview.mergeRequests.filter((item) => item.reviewed).length
  const findings = overview.mergeRequests.reduce((sum, item) => sum + item.openFindings, 0)
  const tasks = taskCount(overview)
  const status =
    total > 0 && reviewed === total
      ? t('release.badge.allReviewed')
      : t('release.badge.someReviewed', { reviewed, total })
  const summary = `${t('release.badge.label')} ${overview.version} · ${t('release.badge.counts', { mergeRequests: total, tasks })} · ${status}`
  const days = daysSince(overview.latest?.at, input.now)
  const meta = [
    `\`${overview.source}\` → \`${overview.target}\``,
    overview.latest
      ? days === undefined
        ? overview.latest.tag
        : t('release.since', { tag: overview.latest.tag, days })
      : t('release.firstRelease'),
    t(`release.pipeline.${overview.pipeline}`),
  ].join(' · ')
  const why = t(`release.bump.${overview.bump}`, {
    breaking: overview.counts.breaking,
    features: overview.counts.features,
    fixes: overview.counts.fixes,
    internal: overview.counts.internal,
  })
  const tagLabel = t('release.createTag', { tag: overview.tag })
  const tagHint = t('release.createTagHint', { branch: overview.target })
  const tag = overview.tagUrl
    ? {
        label: tagLabel,
        href: overview.tagUrl,
        hint: tagHint,
        ...(images && { image: images.tagButton(overview.tag) }),
      }
    : undefined
  const bumpRow = tag ? `${why}\n\n${hintedButton(tag)}` : why
  const groups = (['features', 'fixes', 'internal'] as const).flatMap((group) => {
    const items = overview.mergeRequests.filter((item) => item.group === group)
    if (!items.length) return []
    return [
      `**${t(`release.group.${group}`)} · ${items.length}**`,
      items
        .map(
          (item) =>
            `- ${item.tickets.length ? ticketsOf(item) : `_${t('release.noTask')}_`} ${item.breaking ? `**${t('release.breaking')}** ` : ''}${oneLine(item.title)} · ${mrRef(item)}${sizeOf(item)}`,
        )
        .join('\n'),
    ]
  })
  const outside = [
    ...overview.outside.dependencies.map((dep) =>
      dep.change === 'updated'
        ? t('release.dependencyUpdated', {
            name: `\`${dep.name}\``,
            from: dep.from ?? '',
            to: dep.to ?? '',
          })
        : dep.change === 'added'
          ? t('release.dependencyAdded', { name: `\`${dep.name}\``, to: dep.to ?? '' })
          : t('release.dependencyRemoved', { name: `\`${dep.name}\`` }),
    ),
    ...overview.outside.envVars.map((env) =>
      env.value
        ? t('release.envVar', { name: `\`${env.name}\``, value: `\`${env.value}\`` })
        : t('release.envVarBare', { name: `\`${env.name}\`` }),
    ),
    ...overview.outside.migrations.map((path) => {
      const tables = overview.outside.migrationTables?.find((each) => each.path === path)?.tables
      const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.\w+$/, '')
      return tables?.length
        ? t('release.migrationTables', {
            name: `\`${name}\``,
            tables: tables.map((table) => `\`${table}\``).join(', '),
          })
        : t('release.migration', { path: `\`${path}\`` })
    }),
    ...(overview.apiChanges ?? []).map((change) => t('release.apiChange', { change })),
  ]
  const missing = overview.mergeRequests.filter((item) => !item.reviewed)
  const vulnerabilities =
    overview.criticalVulnerabilities === undefined
      ? t('release.vulnerabilitiesUnknown')
      : overview.criticalVulnerabilities === 0
        ? t('release.vulnerabilitiesNone')
        : t('release.vulnerabilitiesSome', { count: overview.criticalVulnerabilities })
  const before = [
    ...(total
      ? [
          missing.length
            ? t('release.reviewedSome', {
                reviewed,
                count: total,
                missing: missing
                  .slice(0, 10)
                  .map((item) => `!${item.id}`)
                  .join(', '),
                findings,
              })
            : t('release.reviewedAll', { count: total, findings }),
        ]
      : []),
    vulnerabilities,
    ...(overview.blockedPaths.length
      ? [
          t('release.blockedPaths', {
            paths: overview.blockedPaths
              .slice(0, 5)
              .map((path) => `\`${path}\``)
              .join(', '),
          }),
        ]
      : []),
    ...overview.outside.envVars.map((env) =>
      env.value
        ? t('release.setEnv', { name: `\`${env.name}\``, value: `\`${env.value}\`` })
        : t('release.setEnvBare', { name: `\`${env.name}\`` }),
    ),
  ]
  const attention =
    missing.length > 0 ||
    (overview.criticalVulnerabilities ?? 1) > 0 ||
    overview.blockedPaths.length > 0 ||
    overview.outside.envVars.length > 0
  const beforeList = before.map((line) => `- ${line}`).join('\n')
  const notes = input.texts?.notes ?? fallbackNotes(overview, messages)
  const badge = images
    ? `![${summary}](${images.badge({ version: overview.version, mergeRequests: total, tasks, reviewed })})`
    : `**${summary}**`
  const commits =
    input.mergeRequestUrl && /^https?:\/\//.test(input.mergeRequestUrl)
      ? `${input.mergeRequestUrl.replace(/\/+$/, '')}/commits`
      : undefined
  return [
    RELEASE_MARKER,
    `${images && commits ? `[${badge}](${commits})` : badge}<br>\n<sub>${meta}</sub>`,
    bumpRow,
    input.texts ? `#### ${t('release.forUsers')}\n\n${input.texts.users}` : '',
    attention
      ? `#### ${t('release.beforeMerge')}\n\n${beforeList}`
      : collapsed(t('release.beforeMergeClear'), beforeList),
    groups.length
      ? collapsed(
          `${t('release.tasks')}: ${t('release.tasksSummary', {
            features: overview.counts.features,
            fixes: overview.counts.fixes,
            internal: overview.counts.internal,
          })}`,
          [
            groups.join('\n\n'),
            overview.commitsCapped ? `_${t('release.capped', { count: RELEASE_COMMIT_CAP })}_` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        )
      : t('release.noMergeRequests', {
          source: `\`${overview.source}\``,
          target: `\`${overview.target}\``,
        }),
    outside.length
      ? collapsed(
          `${t('release.outsideCode')}: ${outside.length}`,
          outside.map((line) => `- ${line}`).join('\n'),
        )
      : `<sub>${t('release.nothingOutside')}</sub>`,
    notes
      ? `<details><summary>${t('release.draftNotes')}</summary>\n\n<sub>${t('release.draftNotesHint')}</sub>\n\n${fence(notes, 'markdown')}\n\n</details>`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function fallbackNotes(overview: ReleaseOverview, messages: ReviewMessages): string {
  return (['features', 'fixes', 'internal'] as const)
    .flatMap((group) => {
      const items = overview.mergeRequests.filter((item) => item.group === group)
      if (!items.length) return []
      return [
        `### ${messages.t(`release.group.${group}`)}\n\n${items
          .map(
            (item) =>
              `- ${item.title}${item.tickets.length ? ` (${item.tickets.join(', ')})` : ''}`,
          )
          .join('\n')}`,
      ]
    })
    .join('\n\n')
}

/**
 * Posts `body` as the release overview of merge request `id`, or edits the note that already
 * carries `RELEASE_MARKER`, so every run keeps one overview. Returns the note id when known.
 */
export async function upsertMarkedNote(
  forge: Pick<GitForge, 'listDiscussions' | 'postMergeRequestNote' | 'updateMergeRequestNote'>,
  repo: string,
  id: number,
  body: string,
  marker: string,
  botUsername?: string,
): Promise<number | undefined> {
  const discussions = (await forge.listDiscussions?.(repo, id)) ?? []
  const existing = discussions
    .flatMap((discussion) => discussion.notes)
    .find(
      (note) =>
        note.body.includes(marker) && (botUsername === undefined || note.author === botUsername),
    )
  if (existing && typeof existing.id === 'number' && forge.updateMergeRequestNote) {
    await forge.updateMergeRequestNote(repo, id, existing.id, body)
    return existing.id
  }
  if (!forge.postMergeRequestNote) return undefined
  return (await forge.postMergeRequestNote(repo, id, body)).noteId
}
