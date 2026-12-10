import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import type { RepoRef } from '@holtkeeper/forge'
import { type ReviewMessages, englishReviewMessages } from '@holtkeeper/review'
import { signAction } from '@holtkeeper/review-ui'
import { webPaths, webUrl } from '@holtkeeper/web-paths'
import { z } from 'zod'

import { type ServerDeps, repoKey } from './context.ts'

const SECRET_KEY = 'review-ui:action-secret'

/** Opens the start and end of the action block of a finding comment, which Dismiss replaces. */
export const ACTIONS_START = '<!-- holtkeeper:actions -->'
export const ACTIONS_END = '<!-- /holtkeeper:actions -->'

/**
 * The secret signed action links and badge tokens use: generated once, sealed with the vault and
 * kept in the KV store. `undefined` without a KV store.
 */
export function actionSecret(
  deps: Pick<ServerDeps, 'store' | 'vault'>,
): () => Promise<string | undefined> {
  let cached: Promise<string | undefined> | undefined
  const load = async () => {
    const kv = deps.store.kv
    if (!kv) return undefined
    const stored = z.string().safeParse(await kv.get(SECRET_KEY))
    if (stored.success) return deps.vault.open(stored.data)
    const fresh = randomBytes(32).toString('base64url')
    const sealed = await deps.vault.seal(fresh)
    if (kv.compareAndSet) {
      const won = await kv.compareAndSet(SECRET_KEY, undefined, sealed)
      if (!won) {
        const winner = z.string().parse(await kv.get(SECRET_KEY))
        return deps.vault.open(winner)
      }
    } else await kv.set(SECRET_KEY, sealed)
    return fresh
  }
  return () => {
    cached ??= load().catch((error: unknown) => {
      cached = undefined
      throw error
    })
    return cached
  }
}

const mac = (secret: string, value: string) =>
  createHmac('sha256', `badge:${secret}`).update(value).digest('base64url')

/** A token naming one repository for the public suggestions badge. */
export function badgeToken(secret: string, repo: RepoRef): string {
  const body = Buffer.from(repoKey(repo)).toString('base64url')
  return `${body}.${mac(secret, body)}`
}

/** The repository a badge token names, or `undefined` when it was not signed with `secret`. */
export function verifyBadgeToken(secret: string, token: string): string | undefined {
  const [body, signature, ...rest] = token.split('.')
  if (!body || !signature || rest.length || token.length > 512) return undefined
  const expected = Buffer.from(mac(secret, body))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined
  return Buffer.from(body, 'base64url').toString()
}

/** Panel URL of the Rules tab of `repo` at `section`. */
export const rulesPageUrl = (publicUrl: string, repo: RepoRef, section?: string) =>
  webUrl(publicUrl, webPaths.repo(repoKey(repo), { tab: 'rules', ...(section && { section }) }))

/** An image button wrapped in a link, as the bot posts it. */
const button = (label: string, image: string, href: string) => `[![${label}](${image})](${href})`

/**
 * The action block under a finding: the signed Dismiss button, the note under it and the same
 * link as plain text, between `ACTIONS_START` and `ACTIONS_END`.
 */
export function dismissFooter(input: {
  publicUrl: string
  secret: string
  repo: RepoRef
  mergeRequest: number
  finding: string
  now: Date
  bot?: string
  messages?: ReviewMessages
}): string {
  const messages = input.messages ?? englishReviewMessages
  const token = signAction(input.secret, {
    forge: input.repo.forge,
    repo: input.repo.path,
    mr: input.mergeRequest,
    action: 'dismiss',
    finding: input.finding,
    issuedAt: input.now.getTime(),
  })
  const label = messages.t('finding.dismiss')
  const href = webUrl(input.publicUrl, `/act/${token}`)
  return [
    ACTIONS_START,
    button(label, webUrl(input.publicUrl, '/badge/dismiss.svg'), href),
    `<sub>${messages.t('finding.dismissNote', { bot: input.bot ? `@${input.bot}` : 'Holtkeeper' })} · [${label}](${href})</sub>`,
    ACTIONS_END,
  ].join('\n\n')
}

/** What replaces the action block of a dismissed finding: the note and the live suggestions button. */
export function dismissedBlock(input: {
  publicUrl: string
  secret: string
  repo: RepoRef
  messages?: ReviewMessages
}): string {
  const messages = input.messages ?? englishReviewMessages
  const label = messages.t('finding.viewSuggestions')
  const href = rulesPageUrl(input.publicUrl, input.repo, 'suggestions')
  const image = webUrl(
    input.publicUrl,
    `/badge/suggestions/${badgeToken(input.secret, input.repo)}.svg`,
  )
  return [
    ACTIONS_START,
    `_${messages.t('finding.dismissed')}_`,
    button(label, image, href),
    `<sub>[${label}](${href})</sub>`,
    ACTIONS_END,
  ].join('\n\n')
}

/** `body` with its action block replaced by `block`; `block` added before the marker when it has none. */
export function replaceActions(body: string, block: string): string {
  const start = body.indexOf(ACTIONS_START)
  const end = body.indexOf(ACTIONS_END)
  if (start >= 0 && end > start)
    return body.slice(0, start) + block + body.slice(end + ACTIONS_END.length)
  const marker = body.lastIndexOf('<!--')
  return marker >= 0
    ? `${body.slice(0, marker).trimEnd()}\n\n${block}\n\n${body.slice(marker)}`
    : `${body.trimEnd()}\n\n${block}`
}
