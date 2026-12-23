import type { GitForge, RepoRef } from '@holtkeeper/forge'
import {
  newTagUrl,
  rangeChanges,
  releaseSettings,
  versionTags,
  writeAnnouncementNotes,
} from '@holtkeeper/release'
import { resolveSetting } from '@holtkeeper/settings'

import { aiLanguageOf } from '../ai-language.ts'
import type { ServerDeps } from '../context.ts'
import type { SlackDirectory, SlackMessageBody, SlackPoster } from '../slack/client.ts'

const AGENT_ACTOR = 'agent:release-announce'
const RELEASE_NOTES_POSTED_PREFIX = 'slack:ops:release-notes-posted:'
const RELEASE_NOTES_POSTED_TTL_SECONDS = 30 * 86_400

const escapeMrkdwn = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const bumpEmoji = (bump: 'major' | 'minor' | 'patch'): string => {
  if (bump === 'major') return ':red_circle:'
  if (bump === 'minor') return ':large_yellow_circle:'
  return ':large_green_circle:'
}

const humanizeSlug = (slug: string): string =>
  slug
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')

const displayReleaseTitle = (repoPath: string): string => {
  const parts = repoPath.split('/').filter(Boolean)
  if (parts.length >= 2) {
    const parent = parts.at(-2)!
    const leaf = parts.at(-1)!
    return `${humanizeSlug(parent)} ${leaf}`
  }
  return parts.at(-1) ?? repoPath
}

interface SlackReleaseCardInput {
  repoPath: string
  previousTag?: string | undefined
  tag: string
  bump: 'major' | 'minor' | 'patch'
  overview?: string | undefined
  highlights: readonly string[]
  tasks: readonly { key: string; url?: string | undefined }[]
  createTagUrl?: string | undefined
  mergeRequestUrl?: string | undefined
}

function renderSlackReleaseNotesCard(input: SlackReleaseCardInput): SlackMessageBody {
  const displayTitle = displayReleaseTitle(input.repoPath)
  const headerText = `🚀 New release · ${displayTitle}`.slice(0, 150)
  const versionLine = [
    input.previousTag
      ? `~${escapeMrkdwn(input.previousTag)}~ → *${escapeMrkdwn(input.tag)}*`
      : `*${escapeMrkdwn(input.tag)}*`,
    `${bumpEmoji(input.bump)} ${input.bump}`,
  ].join('   ')

  const introLines = [
    versionLine,
    ...(input.overview?.trim() ? [escapeMrkdwn(input.overview.trim())] : []),
  ]

  const blocks: Record<string, unknown>[] = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: headerText,
        emoji: true,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: introLines.join('\n').slice(0, 2900),
      },
    },
  ]

  if (input.highlights.length > 0) {
    const bulletLines = input.highlights
      .slice(0, 10)
      .map((line) => `• ${escapeMrkdwn(line.trim())}`)
      .join('\n')
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: bulletLines.slice(0, 2900),
      },
    })
  }

  if (input.tasks.length > 0) {
    const taskLinks = input.tasks
      .slice(0, 20)
      .map((t) => (t.url ? `<${escapeMrkdwn(t.url)}|${escapeMrkdwn(t.key)}>` : escapeMrkdwn(t.key)))
      .join(', ')
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `📋 ${taskLinks}`.slice(0, 2900),
        },
      ],
    })
  }

  const actions: Record<string, unknown>[] = []
  if (input.createTagUrl) {
    actions.push({
      type: 'button',
      style: 'primary',
      action_id: `slack_ops:release_tag_link:${input.tag.slice(0, 40)}`,
      text: {
        type: 'plain_text',
        text: `Create tag ${input.tag}`.slice(0, 75),
        emoji: true,
      },
      url: input.createTagUrl,
    })
  }
  if (input.mergeRequestUrl) {
    actions.push({
      type: 'button',
      action_id: 'slack_ops:release_mr_link',
      text: {
        type: 'plain_text',
        text: 'Merge request',
        emoji: true,
      },
      url: input.mergeRequestUrl,
    })
  }
  if (actions.length > 0) {
    blocks.push({ type: 'actions', elements: actions })
  }

  return {
    text: `🚀 New release: ${displayTitle} ${input.tag}`,
    blocks,
  }
}

async function channelAlreadyHasReleaseCard(
  directory: SlackDirectory | undefined,
  channelId: string,
  repoPath: string,
  tag: string,
): Promise<boolean> {
  if (!directory?.listChannelHistory) return false
  const recent = await directory
    .listChannelHistory({ channel: channelId, limit: 15 })
    .catch(() => [])
  const displayTitle = displayReleaseTitle(repoPath).toLowerCase()
  const lowerTag = tag.toLowerCase()
  const bareVer = lowerTag.replace(/^v/u, '')
  const leaf = (repoPath.split('/').at(-1) ?? repoPath).toLowerCase()
  return recent.some((msg) => {
    const lower = msg.text.toLowerCase()
    if (!lower.includes('new release')) return false
    const matchesVer = lower.includes(lowerTag) || (bareVer.length >= 3 && lower.includes(bareVer))
    const matchesRepo =
      lower.includes(displayTitle) || lower.includes(repoPath.toLowerCase()) || lower.includes(leaf)
    return matchesVer && matchesRepo
  })
}

export async function postMergedReleaseCardIfNeeded(
  deps: ServerDeps,
  options: {
    forge: GitForge
    repo: RepoRef
    channelId: string
    poster: SlackPoster
    directory?: SlackDirectory | undefined
    targetBranch: string
    mergeRequestId: number
    mergeRequestUrl: string
    currentVersion?: string | undefined
    nextVersion?: string | undefined
    bump?: 'major' | 'minor' | 'patch' | undefined
    tag?: string | undefined
    tasks: readonly { key: string; title?: string | undefined; url?: string | undefined }[]
    channelLanguage?: string | undefined
  },
): Promise<boolean> {
  const { forge, repo, channelId, poster, directory } = options
  const kv = deps.store.kv
  const dedupeKey = `${RELEASE_NOTES_POSTED_PREFIX}${channelId}:${repo.forge}:${repo.path}:mr:${options.mergeRequestId}`
  if (kv) {
    const already = await kv.get(dedupeKey).catch(() => undefined)
    if (already) return false
  }

  const releaseEntries = await deps.store.settings.list('releases').catch(() => [])
  const settings = releaseSettings(resolveSetting(releaseEntries, 'releases', repo)?.value)
  const rawTags = forge.listTags
    ? await forge.listTags(repo.path, { limit: 50 }).catch(() => [])
    : []
  const parsedVersions = versionTags(settings, rawTags)
  const latest = parsedVersions[0]

  const effectiveTag =
    options.tag ??
    (options.nextVersion
      ? settings.version.tagFormat.replace('{version}', options.nextVersion)
      : undefined)
  if (!effectiveTag) return false

  if (await channelAlreadyHasReleaseCard(directory, channelId, repo.path, effectiveTag)) {
    if (kv)
      await kv
        .set(dedupeKey, { skipped: 'already-in-channel' }, RELEASE_NOTES_POSTED_TTL_SECONDS)
        .catch(() => {})
    return false
  }

  const range = await rangeChanges({
    forge,
    repo,
    settings,
    ...(latest ? { from: latest.sha, current: latest.version } : {}),
    to: options.targetBranch,
    ...(kv ? { cache: kv } : {}),
  }).catch(() => undefined)

  const entries = range?.entries ?? []
  const includedEntries = entries.filter((e) => e.included)
  if (includedEntries.length === 0 && options.tasks.length === 0) return false

  const chosenBump: 'major' | 'minor' | 'patch' =
    options.bump ?? (range?.bump === 'major' || range?.bump === 'minor' ? range.bump : 'patch')

  let overview: string | undefined
  let highlights: string[] = []

  if (includedEntries.length > 0) {
    const agent = await deps.automaticAgentFor?.(repo, AGENT_ACTOR).catch(() => undefined)
    if (agent) {
      const language =
        options.channelLanguage?.trim() || (await aiLanguageOf(deps, repo).catch(() => 'English'))
      const notes = await writeAnnouncementNotes(agent, {
        packages: [
          {
            name: repo.path,
            version: options.nextVersion ?? effectiveTag.replace(/^v/u, ''),
            ...(latest ? { previous: latest.version } : {}),
            entries: includedEntries,
          },
        ],
        language,
      }).catch(() => undefined)
      const first = notes?.[0]
      if (first) {
        overview = first.overview
        highlights = first.highlights
      }
    }
    if (highlights.length === 0) {
      highlights = includedEntries.slice(0, 8).map((entry) => entry.text)
    }
  } else {
    highlights = options.tasks
      .filter((t) => Boolean(t.title))
      .slice(0, 8)
      .map((t) => `${t.key}: ${t.title}`)
  }

  const mergedKeys = new Map<string, { key: string; url?: string | undefined }>()
  for (const t of options.tasks) mergedKeys.set(t.key, { key: t.key, url: t.url })
  for (const t of range?.tasks ?? []) {
    if (!mergedKeys.has(t.key)) mergedKeys.set(t.key, { key: t.key, url: t.url })
  }
  const allKeys = [...mergedKeys.keys()]
  if (allKeys.some((k) => !mergedKeys.get(k)?.url) && deps.issueTracker) {
    const tracker = await deps.issueTracker(repo).catch(() => undefined)
    const issues = tracker ? await tracker.issues(allKeys).catch(() => []) : []
    for (const issue of issues) {
      if (issue.url) mergedKeys.set(issue.key, { key: issue.key, url: issue.url })
    }
  }

  const repoWebUrl =
    forge.repoWebUrl?.(repo.path) ??
    (await forge
      .getRepository(repo.path)
      .then((r) => r.webUrl)
      .catch(() => undefined))
  const createTagUrl = repoWebUrl
    ? newTagUrl(repoWebUrl, options.targetBranch, effectiveTag)
    : undefined

  if (await channelAlreadyHasReleaseCard(directory, channelId, repo.path, effectiveTag)) {
    if (kv)
      await kv
        .set(dedupeKey, { skipped: 'already-in-channel' }, RELEASE_NOTES_POSTED_TTL_SECONDS)
        .catch(() => {})
    return false
  }

  const card = renderSlackReleaseNotesCard({
    repoPath: repo.path,
    previousTag:
      latest?.tag ??
      (options.currentVersion ? `v${options.currentVersion.replace(/^v/u, '')}` : undefined),
    tag: effectiveTag,
    bump: chosenBump,
    overview,
    highlights,
    tasks: [...mergedKeys.values()],
    createTagUrl,
    mergeRequestUrl: options.mergeRequestUrl,
  })

  const posted = await poster.post({
    channel: channelId,
    ...card,
  })
  if (posted.ok && kv) {
    await kv
      .set(dedupeKey, { ts: posted.ts ?? true }, RELEASE_NOTES_POSTED_TTL_SECONDS)
      .catch(() => {})
  }
  return posted.ok
}

export async function postTaggedReleaseCardIfNeeded(
  deps: ServerDeps,
  options: {
    forge: GitForge
    repo: RepoRef
    channelId: string
    poster: SlackPoster
    directory?: SlackDirectory | undefined
    tag: string
    tagSha: string
    tagUrl?: string | undefined
    currentVersion?: string | undefined
    bump?: 'major' | 'minor' | 'patch' | undefined
    tasks: readonly { key: string; title?: string | undefined; url?: string | undefined }[]
    channelLanguage?: string | undefined
  },
): Promise<boolean> {
  const { forge, repo, channelId, poster, directory } = options
  const kv = deps.store.kv
  const dedupeKey = `${RELEASE_NOTES_POSTED_PREFIX}${channelId}:${repo.forge}:${repo.path}:tag:${options.tag}`
  if (kv) {
    const already = await kv.get(dedupeKey).catch(() => undefined)
    if (already) return false
  }
  if (await channelAlreadyHasReleaseCard(directory, channelId, repo.path, options.tag)) {
    if (kv)
      await kv
        .set(dedupeKey, { skipped: 'already-in-channel' }, RELEASE_NOTES_POSTED_TTL_SECONDS)
        .catch(() => {})
    return false
  }

  const releaseEntries = await deps.store.settings.list('releases').catch(() => [])
  const settings = releaseSettings(resolveSetting(releaseEntries, 'releases', repo)?.value)
  const rawTags = forge.listTags
    ? await forge.listTags(repo.path, { limit: 50 }).catch(() => [])
    : []
  const parsedVersions = versionTags(settings, rawTags)
  const previous = parsedVersions.find((v) => v.tag !== options.tag && v.sha !== options.tagSha)

  const range = await rangeChanges({
    forge,
    repo,
    settings,
    ...(previous ? { from: previous.sha, current: previous.version } : {}),
    to: options.tagSha,
    ...(kv ? { cache: kv } : {}),
  }).catch(() => undefined)

  const includedEntries = (range?.entries ?? []).filter((e) => e.included)
  if (includedEntries.length === 0 && options.tasks.length === 0) return false

  const chosenBump: 'major' | 'minor' | 'patch' =
    options.bump ?? (range?.bump === 'major' || range?.bump === 'minor' ? range.bump : 'patch')

  let overview: string | undefined
  let highlights: string[] = []
  if (includedEntries.length > 0) {
    const agent = await deps.automaticAgentFor?.(repo, AGENT_ACTOR).catch(() => undefined)
    if (agent) {
      const language =
        options.channelLanguage?.trim() || (await aiLanguageOf(deps, repo).catch(() => 'English'))
      const notes = await writeAnnouncementNotes(agent, {
        packages: [
          {
            name: repo.path,
            version: options.tag.replace(/^v/u, ''),
            ...(previous ? { previous: previous.version } : {}),
            entries: includedEntries,
          },
        ],
        language,
      }).catch(() => undefined)
      const first = notes?.[0]
      if (first) {
        overview = first.overview
        highlights = first.highlights
      }
    }
    if (highlights.length === 0) {
      highlights = includedEntries.slice(0, 8).map((entry) => entry.text)
    }
  } else {
    highlights = options.tasks
      .filter((t) => Boolean(t.title))
      .slice(0, 8)
      .map((t) => `${t.key}: ${t.title}`)
  }

  const mergedKeys = new Map<string, { key: string; url?: string | undefined }>()
  for (const t of options.tasks) mergedKeys.set(t.key, { key: t.key, url: t.url })
  for (const t of range?.tasks ?? []) {
    if (!mergedKeys.has(t.key)) mergedKeys.set(t.key, { key: t.key, url: t.url })
  }
  const allKeys = [...mergedKeys.keys()]
  if (allKeys.some((k) => !mergedKeys.get(k)?.url) && deps.issueTracker) {
    const tracker = await deps.issueTracker(repo).catch(() => undefined)
    const issues = tracker ? await tracker.issues(allKeys).catch(() => []) : []
    for (const issue of issues) {
      if (issue.url) mergedKeys.set(issue.key, { key: issue.key, url: issue.url })
    }
  }

  const card = renderSlackReleaseNotesCard({
    repoPath: repo.path,
    previousTag:
      previous?.tag ??
      (options.currentVersion ? `v${options.currentVersion.replace(/^v/u, '')}` : undefined),
    tag: options.tag,
    bump: chosenBump,
    overview,
    highlights,
    tasks: [...mergedKeys.values()],
    ...(options.tagUrl ? { mergeRequestUrl: options.tagUrl } : {}),
  })
  if (options.tagUrl && card.blocks) {
    const actionsIdx = card.blocks.findIndex((b) => b['type'] === 'actions')
    if (actionsIdx >= 0) {
      const nextBlocks = [...card.blocks]
      nextBlocks[actionsIdx] = {
        type: 'actions',
        elements: [
          {
            type: 'button',
            action_id: 'slack_ops:release_tag_view',
            text: { type: 'plain_text', text: `Tag ${options.tag}`.slice(0, 75), emoji: true },
            url: options.tagUrl,
          },
        ],
      }
      card.blocks = nextBlocks
    }
  }

  const posted = await poster.post({
    channel: channelId,
    ...card,
  })
  if (posted.ok && kv) {
    await kv
      .set(dedupeKey, { ts: posted.ts ?? true }, RELEASE_NOTES_POSTED_TTL_SECONDS)
      .catch(() => {})
  }
  return posted.ok
}
