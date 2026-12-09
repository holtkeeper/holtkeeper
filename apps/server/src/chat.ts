import { can, type Principal } from '@holtkeeper/access'
import {
  type ChatCommand,
  type ChatRouter,
  type ChatSurface,
  createChatRouter,
  defineCommand,
  mergeRequestSurface,
  textCard,
} from '@holtkeeper/chat'
import type { RepoRef } from '@holtkeeper/forge'
import { parseVerifyCommand } from '@holtkeeper/identities'
import { webPaths, webUrl } from '@holtkeeper/web-paths'
import { z } from 'zod'

import { releaseCommand } from './chat-release.ts'
import { type ChatReplies, chatReplies } from './chat-threads.ts'
import { webSurface } from './chat-web.ts'
import { type ServerDeps, repoKey, repoTarget } from './context.ts'
import { identitiesFor } from './routes/accounts.ts'

/** Hidden marker of every chat note, so events skip them and review replies leave them alone. */
export const CHAT_MARKER = 'holtkeeper:chat'

/** The chat side of a server: surfaces and the router. */
export interface ServerChat {
  /** `merge-requests` and `web`. */
  surface(id: string): ChatSurface | undefined
  /** Agent replies in team chat threads. */
  readonly replies: ChatReplies
  /**
   * A router with the built-in commands plus `extra` (e.g. commands that queue analyzers). With
   * `principal` (the panel's signed-in person) actions are checked against its grants; otherwise
   * the actor's linked account decides.
   */
  router(extra?: readonly ChatCommand<unknown>[], options?: { principal?: Principal }): ChatRouter
}

function createServerChat(deps: ServerDeps): ServerChat {
  const { config, store } = deps
  const web = webSurface(store.chat, deps.now)
  const replies = chatReplies(deps)

  const mergeRequests = mergeRequestSurface({
    forgeOf: (forge) => config.forges[forge]?.create(),
    marker: CHAT_MARKER,
  })
  const surface = (id: string): ChatSurface | undefined => {
    if (id === mergeRequests.id) return mergeRequests
    if (id === web.id) return web
    return undefined
  }

  const pageOf = (repo: RepoRef) => {
    const base = config.server?.publicUrl
    return base ? webUrl(base, webPaths.releaseTimeline(repoKey(repo))) : undefined
  }

  const verify = defineCommand({
    name: 'verify',
    summary: 'Proves you own this account, with the code from Account → Linked accounts.',
    usage: '<code>',
    positional: ['code'],
    options: z.object({ code: z.string().min(1) }),
    async run({ options, message, reply }) {
      const identities = identitiesFor(deps)
      if (!identities) {
        await reply(textCard('', 'This server keeps no linked accounts.', 'warning'))
        return
      }
      const code = parseVerifyCommand(`/holtkeeper verify ${options.code}`)
      const result = code
        ? await identities.completeChallenge({
            provider: message.actor.provider,
            externalId: message.actor.externalId,
            ...(message.actor.username && { username: message.actor.username }),
            code,
          })
        : { ok: false as const, reason: 'wrong-code' }
      await reply(
        result.ok
          ? textCard('', 'Your account is verified.', 'good')
          : textCard('', `Verification failed: ${result.reason}.`, 'warning'),
      )
    },
  })

  const release = releaseCommand({ deps, pageOf })

  const router = (
    extra: readonly ChatCommand<unknown>[] = [],
    options: { principal?: Principal } = {},
  ) =>
    createChatRouter({
      commands: [...extra, verify, release],
      authorize: async (actor, action, repo) => {
        const signedIn = options.principal
        if (signedIn)
          return can(
            signedIn,
            action,
            repo ? { kind: 'repo', repo: repoTarget(config, repo) } : { kind: 'global' },
          )
            ? { allowed: true, principal: signedIn }
            : { allowed: false, reason: 'forbidden' }
        const identities = identitiesFor(deps)
        if (!identities) return { allowed: false, reason: 'not-linked' }
        if (repo) {
          const result = await identities.authorizeExternal({
            provider: actor.provider,
            externalId: actor.externalId,
            action,
            repo: repoTarget(config, repo),
          })
          return result.allowed && result.principal
            ? { allowed: true, principal: result.principal }
            : { allowed: false, reason: result.reason }
        }
        const principal = await identities.resolveExternalActor(actor)
        if (!principal) return { allowed: false, reason: 'not-linked' }
        return can(principal, action, { kind: 'global' })
          ? { allowed: true, principal }
          : { allowed: false, reason: 'forbidden' }
      },
      onError: (error) =>
        console.error(
          `chat: command failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
    })

  return { surface, replies, router }
}

const chats = new WeakMap<ServerDeps, ServerChat>()

/** The one chat of a server, shared by forge events and the panel. */
export function chatFor(deps: ServerDeps): ServerChat {
  let chat = chats.get(deps)
  if (!chat) {
    chat = createServerChat(deps)
    chats.set(deps, chat)
  }
  return chat
}
