import type { LinkToken, User, UserStore } from '@holtkeeper/store'

import { hashToken, looksLikeToken, randomToken } from './tokens.ts'

export interface IssuedLink {
  link: string
  expiresAt: string
}

/** Stores a new single-use login link for `userId` and returns its URL; only the hash is kept. */
export async function issueLink(
  store: UserStore,
  input: { origin: string; userId: string; ttlMs: number; now: Date; createdBy?: string },
): Promise<IssuedLink> {
  const token = randomToken()
  const expiresAt = new Date(input.now.getTime() + input.ttlMs).toISOString()
  await store.putLinkToken({
    tokenHash: hashToken(token),
    userId: input.userId,
    purpose: 'login',
    expiresAt,
    createdBy: input.createdBy,
  })
  return { link: `${input.origin}/api/auth/link/${token}/login`, expiresAt }
}

/**
 * Why a link cannot sign in: `used`, `expired`, or unknown (`missing`, including disabled users
 * and accounts that sign in through a provider since the link was issued).
 */
export type LinkProblem = 'used' | 'expired' | 'missing'

/** The unused, unexpired login link behind `token` and its enabled agent account. */
export async function openLink(
  store: UserStore,
  token: string,
  now: Date,
): Promise<{ link: LinkToken; user: User } | { problem: LinkProblem }> {
  const link = looksLikeToken(token) ? await store.getLinkToken(hashToken(token)) : undefined
  const user = link && (await store.getUser(link.userId))
  if (!link || !user || link.purpose !== 'login' || user.disabled) return { problem: 'missing' }
  if ((await store.listIdentities(user.id)).length > 0) return { problem: 'missing' }
  if (link.usedAt) return { problem: 'used' }
  if (link.expiresAt <= now.toISOString()) return { problem: 'expired' }
  return { link, user }
}

export const markLinkUsed = (store: UserStore, link: LinkToken, now: Date) =>
  store.putLinkToken({ ...link, usedAt: now.toISOString() })
