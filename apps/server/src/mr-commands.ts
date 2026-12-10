import { can, type Principal } from '@holtkeeper/access'
import {
  type ChatCommand,
  type ChatRouter,
  type ChatSurface,
  createChatRouter,
  mergeRequestSurface,
} from '@holtkeeper/chat'

import { type ServerDeps } from './context.ts'
import { principalForForgeAccount } from './forge-actors.ts'

/** Hidden marker of every command answer, so events skip them and review replies leave them alone. */
export const COMMAND_MARKER = 'holtkeeper:chat'

/** Merge request note commands of a server: the surface that answers them and the router. */
interface MergeRequestCommands {
  /** Answers on the merge request a command was posted on. */
  readonly surface: ChatSurface
  /**
   * A router with the built-in `help` plus `extra` (e.g. commands that queue analyzers). With
   * `principal` actions are checked against its grants; otherwise the Holtkeeper user behind the
   * actor's forge account (matched through the sign-in identity) decides.
   */
  router(extra?: readonly ChatCommand<unknown>[], options?: { principal?: Principal }): ChatRouter
}

function createCommands(deps: ServerDeps): MergeRequestCommands {
  const { config } = deps
  const surface = mergeRequestSurface({
    forgeOf: (forge) => config.forges[forge]?.create(),
    marker: COMMAND_MARKER,
  })

  const router = (
    extra: readonly ChatCommand<unknown>[] = [],
    options: { principal?: Principal } = {},
  ) =>
    createChatRouter({
      commands: [...extra],
      authorize: async (actor, action, repo) => {
        const signedIn = options.principal
        if (signedIn)
          return can(signedIn, action, repo ? { kind: 'repo', repo: repo } : { kind: 'global' })
            ? { allowed: true, principal: signedIn }
            : { allowed: false, reason: 'forbidden' }
        if (!repo || !actor.externalId) return { allowed: false, reason: 'not-linked' }
        const principal = await principalForForgeAccount(deps, repo.forge, {
          id: actor.externalId,
        })
        if (!principal) return { allowed: false, reason: 'not-linked' }
        return can(principal, action, { kind: 'repo', repo: repo })
          ? { allowed: true, principal }
          : { allowed: false, reason: 'forbidden' }
      },
      onError: (error) =>
        console.error(
          `commands: command failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
    })

  return { surface, router }
}

const commands = new WeakMap<ServerDeps, MergeRequestCommands>()

/** The merge request commands of a server, shared by every forge event. */
export function mergeRequestCommands(deps: ServerDeps): MergeRequestCommands {
  let found = commands.get(deps)
  if (!found) {
    found = createCommands(deps)
    commands.set(deps, found)
  }
  return found
}
