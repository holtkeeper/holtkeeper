import type { Action, Grant, Principal } from '@holtkeeper/access'
import { grantSchema } from '@holtkeeper/access'
import {
  type McpToolsetName,
  type McpTokenView,
  type SecretReportingMode,
  mcpToolsetCatalog,
} from '@holtkeeper/api'
import { DEFAULT_REPORTING_MODE, reportingModes } from '@holtkeeper/secret-reports'
import type { KvStore, UserStore } from '@holtkeeper/store'
import { z } from 'zod'

/**
 * What a token may do, whatever its owner may: read repositories, analyses and the API catalog,
 * audits, and release state, nothing else. Catalog reach beyond the owner's
 * repositories follows the `access.catalogReach` policy at request time, like the owner's.
 */
const tokenActions: readonly Action[] = [
  'analyses:read',
  'catalog:read',
  'repos:read',
  'audits:read',
  'releases:read',
]

const prefix = 'hk_mcp_'
const tokenKey = (hash: string) => `mcp:token:${hash}`
const ownerKey = (principalId: string) => `mcp:tokens:${principalId}`
const touchEveryMs = 3_600_000

const ownedTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.string(),
  expiresAt: z.string().optional(),
  lastUsedAt: z.string().optional(),
  /** Absent on tokens issued before the choice existed: `DEFAULT_REPORTING_MODE`. */
  secretReports: z.enum(reportingModes).optional(),
  /**
   * Toolsets the owner turned on (`true`) or off (`false`) against their defaults; the rest
   * follow `mcpToolsetCatalog`, so a toolset added later reaches the token when it is on by default.
   */
  toolsets: z.record(z.string(), z.boolean()).optional(),
  hash: z.string(),
})

const storedTokenSchema = ownedTokenSchema.extend({
  principal: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string().optional(),
    provider: z.string(),
    grants: z.array(grantSchema),
  }),
  /** `User.sessionVersion` at issue time; bumping it revokes the token. */
  sessionVersion: z.number().optional(),
})

type StoredToken = z.infer<typeof storedTokenSchema>

type ToolsetChoices = Record<string, boolean>

/** Toolsets that were merged into another: a choice stored under the old name counts for it. */
const MERGED_TOOLSETS: Readonly<Record<string, readonly string[]>> = {
  packages: ['catalog', 'libraries'],
}

/**
 * The toolsets a token serves: its choices over the catalog defaults, in catalog order. A
 * toolset its owner never chose for is off when they had turned off one of the toolsets it
 * replaced (`MERGED_TOOLSETS`), so a merge never serves what the owner had removed.
 */
const toolsetsOf = (choices: ToolsetChoices = {}): McpToolsetName[] =>
  mcpToolsetCatalog
    .filter(
      (toolset) =>
        choices[toolset.name] ??
        ((MERGED_TOOLSETS[toolset.name] ?? []).some((old) => choices[old] === false)
          ? false
          : toolset.defaultOn),
    )
    .map((toolset) => toolset.name)

/** The choices that make a token serve exactly `toolsets`: only differences from the defaults. */
const choicesOf = (toolsets: readonly McpToolsetName[]): ToolsetChoices =>
  Object.fromEntries(
    mcpToolsetCatalog.flatMap((toolset) => {
      const on = toolsets.includes(toolset.name)
      return on === toolset.defaultOn ? [] : [[toolset.name, on]]
    }),
  )

const toHex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

const hashSecret = async (secret: string) =>
  toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)))

const randomSecret = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return `${prefix}${Buffer.from(bytes).toString('base64url')}`
}

/** `grants` cut down to `tokenActions`; grants left without actions are dropped. */
function tokenGrants(grants: readonly Grant[]): Grant[] {
  return grants.flatMap((grant) => {
    const actions = grant.actions.includes('*')
      ? [...tokenActions]
      : tokenActions.filter((action) => grant.actions.includes(action))
    return actions.length ? [{ scope: grant.scope, actions }] : []
  })
}

const view = ({
  id,
  name,
  prefix: shown,
  createdAt,
  expiresAt,
  lastUsedAt,
  secretReports,
  toolsets,
}: Omit<McpTokenView, 'secretReports' | 'toolsets'> & {
  secretReports?: SecretReportingMode | undefined
  toolsets?: ToolsetChoices | undefined
}): McpTokenView => ({
  id,
  name,
  prefix: shown,
  createdAt,
  ...(expiresAt ? { expiresAt } : {}),
  ...(lastUsedAt ? { lastUsedAt } : {}),
  toolsets: toolsetsOf(toolsets),
  secretReports: secretReports ?? DEFAULT_REPORTING_MODE,
})

/** A stored token as its owner's list keeps it, without principal and session. */
const listed = (token: StoredToken) => ownedTokenSchema.parse(token)

/** Options of `mcpTokens`. */
export interface McpTokensOptions {
  kv: KvStore
  /** Users of the `users` auth provider, for the session version that revokes their tokens. */
  users?: Pick<UserStore, 'getUser'>
  /**
   * The owner's current principal (`AuthProvider.principalFor`): tokens of `users` accounts follow
   * it, including access derived from forge roles; `undefined` revokes the token.
   */
  principalFor?: (id: string) => Promise<Principal | undefined>
  now: () => Date
}

/**
 * Personal access tokens for the MCP endpoint and the API catalog routes. Only a SHA-256 of each
 * secret is stored. A token acts as its owner with read-only grants: for `users` accounts the
 * owner's current principal (manual grants and access derived from forge roles), and disabling
 * the user, signing them out everywhere or losing all access revokes it; for other providers the
 * grants at issue time.
 */
export function mcpTokens({ kv, users, principalFor, now }: McpTokensOptions) {
  const listOf = async (principalId: string) => {
    const parsed = z.array(ownedTokenSchema).safeParse(await kv.get(ownerKey(principalId)))
    return parsed.success ? parsed.data : []
  }

  const live = async (principalId: string) => {
    const tokens = await listOf(principalId)
    const at = now().toISOString()
    const alive = tokens.filter((token) => !token.expiresAt || token.expiresAt > at)
    if (alive.length !== tokens.length) await kv.set(ownerKey(principalId), alive)
    return alive
  }

  /** Changes one token in both its record and its owner's list; `false` when it is gone. */
  const update = async (
    principalId: string,
    id: string,
    patch: Pick<Partial<StoredToken>, 'secretReports' | 'toolsets'>,
  ) => {
    const tokens = await live(principalId)
    const token = tokens.find((item) => item.id === id)
    if (!token) return false
    const parsed = storedTokenSchema.safeParse(await kv.get(tokenKey(token.hash)))
    if (!parsed.success) return false
    const ttl = parsed.data.expiresAt
      ? Math.max(1, Math.ceil((Date.parse(parsed.data.expiresAt) - now().getTime()) / 1000))
      : undefined
    await kv.set(tokenKey(token.hash), { ...parsed.data, ...patch }, ttl)
    await kv.set(
      ownerKey(principalId),
      tokens.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    )
    return true
  }

  return {
    /** The caller's tokens that have not expired, newest first. */
    list: async (principal: Principal): Promise<McpTokenView[]> =>
      (await live(principal.id))
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(view),

    /** How many tokens of `principalId` have not expired. Read-only: never prunes the list. */
    active: async (principalId: string) => {
      const at = now().toISOString()
      return (await listOf(principalId)).filter((token) => !token.expiresAt || token.expiresAt > at)
        .length
    },

    /**
     * When any unexpired token of `principalId` was last used; `undefined` when none was. Read-only.
     * Use is recorded at most once an hour per token, so the value is hour-granular.
     */
    lastUsedAt: async (principalId: string): Promise<string | undefined> => {
      const at = now().toISOString()
      return (await listOf(principalId))
        .filter((token) => !token.expiresAt || token.expiresAt > at)
        .map((token) => token.lastUsedAt)
        .filter((value): value is string => value !== undefined)
        .toSorted()
        .at(-1)
    },

    /** Issues a token; `expiresInDays` 0 never expires. Returns the secret once. */
    async create(
      principal: Principal,
      input: {
        name: string
        expiresInDays: number
        secretReports?: SecretReportingMode
        /** Default the catalog defaults. */
        toolsets?: readonly McpToolsetName[]
      },
    ) {
      const secret = randomSecret()
      const hash = await hashSecret(secret)
      const createdAt = now()
      const expiresAt = input.expiresInDays
        ? new Date(createdAt.getTime() + input.expiresInDays * 86_400_000).toISOString()
        : undefined
      const user = principal.provider === 'users' ? await users?.getUser(principal.id) : undefined
      const toolsets = input.toolsets ? choicesOf(input.toolsets) : {}
      const token: StoredToken = {
        id: hash.slice(0, 16),
        name: input.name,
        prefix: secret.slice(0, prefix.length + 4),
        createdAt: createdAt.toISOString(),
        ...(expiresAt ? { expiresAt } : {}),
        secretReports: input.secretReports ?? DEFAULT_REPORTING_MODE,
        ...(Object.keys(toolsets).length ? { toolsets } : {}),
        hash,
        principal: { ...principal, grants: tokenGrants(principal.grants) },
        ...(user ? { sessionVersion: user.sessionVersion } : {}),
      }
      await kv.set(
        tokenKey(hash),
        token,
        input.expiresInDays ? input.expiresInDays * 86_400 : undefined,
      )
      await kv.set(ownerKey(principal.id), [...(await live(principal.id)), listed(token)])
      return { token: view(token), secret }
    },

    /**
     * Sets how one of the caller's tokens reports exposed secrets; `false` when it has none with
     * that id. Takes effect with the token's next request.
     */
    setReporting: (principal: Principal, id: string, mode: SecretReportingMode) =>
      update(principal.id, id, { secretReports: mode }),

    /**
     * Sets which toolsets one of the caller's tokens serves; `false` when it has none with that
     * id. Takes effect with the token's next request.
     */
    setToolsets: (principal: Principal, id: string, toolsets: readonly McpToolsetName[]) =>
      update(principal.id, id, { toolsets: choicesOf(toolsets) }),

    /** Revokes one of the caller's tokens; `false` when it has none with that id. */
    async revoke(principal: Principal, id: string) {
      const tokens = await live(principal.id)
      const token = tokens.find((item) => item.id === id)
      if (!token) return false
      await kv.delete(tokenKey(token.hash))
      await kv.set(
        ownerKey(principal.id),
        tokens.filter((item) => item.id !== id),
      )
      return true
    },

    /**
     * The principal behind `Authorization: Bearer hk_mcp_…` with the token's grants, the token's
     * id, how it reports exposed secrets and the toolsets it serves, or `undefined` when the
     * request carries no valid token.
     */
    async authenticate(request: Request): Promise<
      | {
          principal: Principal
          token: string
          secretReports: SecretReportingMode
          toolsets: McpToolsetName[]
        }
      | undefined
    > {
      const header = request.headers.get('authorization') ?? ''
      const secret = /^Bearer\s+(hk_mcp_[\w-]+)$/i.exec(header.trim())?.[1]
      if (!secret) return undefined
      const hash = await hashSecret(secret)
      const parsed = storedTokenSchema.safeParse(await kv.get(tokenKey(hash)))
      if (!parsed.success) return undefined
      const stored = parsed.data
      const at = now()
      if (stored.expiresAt && stored.expiresAt <= at.toISOString()) return undefined
      if (!(await live(stored.principal.id)).some((token) => token.id === stored.id))
        return undefined
      let principal = stored.principal
      if (principal.provider === 'users' && users) {
        const user = await users.getUser(principal.id)
        if (!user || user.disabled) return undefined
        if (stored.sessionVersion !== undefined && user.sessionVersion !== stored.sessionVersion)
          return undefined
        const current = principalFor ? await principalFor(user.id) : undefined
        if (principalFor && !current) return undefined
        principal = {
          ...principal,
          name: user.name,
          grants: tokenGrants(current?.grants ?? user.grants),
        }
      }
      if (!stored.lastUsedAt || at.getTime() - Date.parse(stored.lastUsedAt) >= touchEveryMs) {
        const lastUsedAt = at.toISOString()
        const ttl = stored.expiresAt
          ? Math.max(1, Math.ceil((Date.parse(stored.expiresAt) - at.getTime()) / 1000))
          : undefined
        await kv.set(tokenKey(hash), { ...stored, lastUsedAt }, ttl)
        const tokens = await listOf(stored.principal.id)
        await kv.set(
          ownerKey(stored.principal.id),
          tokens.map((token) => (token.id === stored.id ? { ...token, lastUsedAt } : token)),
        )
      }
      return {
        principal,
        token: stored.id,
        secretReports: stored.secretReports ?? DEFAULT_REPORTING_MODE,
        toolsets: toolsetsOf(stored.toolsets),
      }
    },
  }
}

export type McpTokens = ReturnType<typeof mcpTokens>
