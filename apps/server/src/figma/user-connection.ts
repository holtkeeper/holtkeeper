import type { Principal } from '@holtkeeper/access'
import type {
  MyFigmaAccountView,
  MyFigmaConnectInput,
  MyFigmaConnectionView,
  MyFigmaRecentFileView,
} from '@holtkeeper/api'
import {
  type FigmaCache,
  type FigmaClient,
  createFigmaClient,
  figmaNodeUrl,
  parseFigmaScopeRef,
} from '@holtkeeper/figma'
import { memoryStore } from '@holtkeeper/store/memory'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'

const USER_FIGMA_PREFIX = 'figma-user:'
const KNOWN_FILE_PREFIX = 'figma-known-file:'
const KNOWN_FILE_TTL_SECONDS = 30 * 24 * 60 * 60
const MAX_RECENT_FILES = 60
const TOKEN_HELP_URL = 'https://www.figma.com/developers/api#access-tokens'

const storedAccountSchema = z.object({
  id: z.string(),
  handle: z.string(),
  email: z.string().optional(),
  avatarUrl: z.string().optional(),
})

const recentFileSchema = z.object({
  fileKey: z.string(),
  name: z.string(),
  url: z.string(),
  thumbnailUrl: z.string().optional(),
  lastModified: z.string().optional(),
  seenAt: z.string(),
})

const storedUserFigmaSchema = z.object({
  sealedToken: z.string(),
  account: storedAccountSchema,
  connectedAt: z.string(),
  teamIds: z.array(z.string()).default([]),
  projectIds: z.array(z.string()).default([]),
  recentFiles: z.array(recentFileSchema).default([]),
})

const knownFileSchema = z.object({
  fileKey: z.string(),
  name: z.string().optional(),
  seenByHandle: z.string().optional(),
  jiraKeys: z.array(z.string()).default([]),
  projectName: z.string().optional(),
  teamId: z.string().optional(),
  updatedAt: z.string(),
})

export type KnownFigmaFileMeta = z.infer<typeof knownFileSchema>

export class UserFigmaInputError extends Error {}

export interface ResolvedFigmaCaller {
  connected: boolean
  client?: FigmaClient
  account?: MyFigmaAccountView
  teamIds: string[]
  projectIds: string[]
  recentFiles: MyFigmaRecentFileView[]
  tokenHelpUrl: string
  accountSettingsUrl?: string
}

export interface UserFigmaService {
  status(principal: Principal, basePublicUrl?: string): Promise<MyFigmaConnectionView>
  connect(
    principal: Principal,
    input: MyFigmaConnectInput,
    basePublicUrl?: string,
  ): Promise<MyFigmaConnectionView>
  disconnect(principal: Principal, basePublicUrl?: string): Promise<MyFigmaConnectionView>
  resolveCaller(principal: Principal, basePublicUrl?: string): Promise<ResolvedFigmaCaller>
  rememberFile(
    principalId: string,
    file: {
      fileKey: string
      name: string
      url?: string
      thumbnailUrl?: string
      lastModified?: string
    },
  ): Promise<void>
  rememberKnownFile(meta: {
    fileKey: string
    name?: string
    seenByHandle?: string
    jiraKey?: string
    projectName?: string
    teamId?: string
  }): Promise<void>
  getKnownFile(fileKey: string): Promise<KnownFigmaFileMeta | undefined>
}

const services = new WeakMap<ServerDeps, UserFigmaService>()

const accountSettingsUrlOf = (basePublicUrl?: string): string | undefined => {
  const clean = basePublicUrl?.replace(/\/+$/u, '')
  return clean ? `${clean}/account/agents#figma` : undefined
}

function parseScopeList(rawItems: readonly string[] | undefined): {
  teamIds: string[]
  projectIds: string[]
} {
  const teamIds = new Set<string>()
  const projectIds = new Set<string>()
  for (const raw of rawItems ?? []) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const parsed = parseFigmaScopeRef(trimmed)
    if (!parsed) {
      throw new UserFigmaInputError(
        `Invalid Figma team or project reference "${trimmed}". Paste a numeric team ID, a Figma team URL, or a Figma project URL.`,
      )
    }
    if (parsed.kind === 'team') teamIds.add(parsed.id)
    else projectIds.add(parsed.id)
  }
  return { teamIds: [...teamIds], projectIds: [...projectIds] }
}

export function userFigmaServiceFor(deps: ServerDeps): UserFigmaService {
  const existing = services.get(deps)
  if (existing) return existing
  const created = createUserFigmaService(deps)
  services.set(deps, created)
  return created
}

function createUserFigmaService(deps: ServerDeps): UserFigmaService {
  const kv = deps.store.kv ?? memoryStore().kv!
  const cacheAdapter: FigmaCache = {
    get: (key) => kv.get(key),
    set: (key, value, ttlSeconds) => kv.set(key, value, ttlSeconds),
    delete: async (key) => {
      await kv.delete(key)
    },
  }

  const readStored = async (principalId: string) => {
    const parsed = storedUserFigmaSchema.safeParse(
      await kv.get(`${USER_FIGMA_PREFIX}${principalId}`),
    )
    return parsed.success ? parsed.data : undefined
  }

  const openClient = async (sealedToken: string): Promise<FigmaClient | undefined> => {
    try {
      const token = await deps.vault.open(sealedToken)
      return createFigmaClient({
        token,
        cache: cacheAdapter,
        ...(deps.figmaFetch ? { fetch: deps.figmaFetch } : {}),
      })
    } catch {
      return undefined
    }
  }

  const toView = (
    stored: z.infer<typeof storedUserFigmaSchema> | undefined,
    basePublicUrl?: string,
  ): MyFigmaConnectionView => {
    const accountSettingsUrl = accountSettingsUrlOf(basePublicUrl ?? deps.config.server?.publicUrl)
    if (!stored) {
      return {
        connected: false,
        teamIds: [],
        projectIds: [],
        recentFiles: [],
        tokenHelpUrl: TOKEN_HELP_URL,
        ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
      }
    }
    return {
      connected: true,
      connectedAt: stored.connectedAt,
      account: stored.account,
      teamIds: stored.teamIds,
      projectIds: stored.projectIds,
      recentFiles: stored.recentFiles,
      tokenHelpUrl: TOKEN_HELP_URL,
      ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
    }
  }

  return {
    async status(principal, basePublicUrl) {
      return toView(await readStored(principal.id), basePublicUrl)
    },

    async connect(principal, input, basePublicUrl) {
      const existing = await readStored(principal.id)
      const token = input.token?.trim()
      const scopes = input.teamIds !== undefined ? parseScopeList(input.teamIds) : undefined

      if (!token) {
        if (!existing) {
          throw new UserFigmaInputError('Enter your Figma personal access token.')
        }
        const updated: z.infer<typeof storedUserFigmaSchema> = {
          ...existing,
          ...(scopes ? { teamIds: scopes.teamIds, projectIds: scopes.projectIds } : {}),
        }
        await kv.set(`${USER_FIGMA_PREFIX}${principal.id}`, updated)
        return toView(updated, basePublicUrl)
      }

      const verifyClient = createFigmaClient({
        token,
        ...(deps.figmaFetch ? { fetch: deps.figmaFetch } : {}),
      })
      let me: Awaited<ReturnType<FigmaClient['me']>>
      try {
        me = await verifyClient.me()
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        throw new UserFigmaInputError(`Could not verify Figma token: ${msg}`)
      }

      const sealedToken = await deps.vault.seal(token)
      const record: z.infer<typeof storedUserFigmaSchema> = {
        sealedToken,
        account: {
          id: me.id,
          handle: me.handle,
          ...(me.email ? { email: me.email } : {}),
          ...(me.avatarUrl ? { avatarUrl: me.avatarUrl } : {}),
        },
        connectedAt: deps.now().toISOString(),
        teamIds: scopes ? scopes.teamIds : (existing?.teamIds ?? []),
        projectIds: scopes ? scopes.projectIds : (existing?.projectIds ?? []),
        recentFiles: existing?.recentFiles ?? [],
      }
      await kv.set(`${USER_FIGMA_PREFIX}${principal.id}`, record)
      return toView(record, basePublicUrl)
    },

    async disconnect(principal, basePublicUrl) {
      await kv.delete(`${USER_FIGMA_PREFIX}${principal.id}`)
      return toView(undefined, basePublicUrl)
    },

    async resolveCaller(principal, basePublicUrl) {
      const accountSettingsUrl = accountSettingsUrlOf(
        basePublicUrl ?? deps.config.server?.publicUrl,
      )
      const stored = await readStored(principal.id)
      if (!stored) {
        return {
          connected: false,
          teamIds: [],
          projectIds: [],
          recentFiles: [],
          tokenHelpUrl: TOKEN_HELP_URL,
          ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
        }
      }
      const client = await openClient(stored.sealedToken)
      if (!client) {
        return {
          connected: false,
          teamIds: stored.teamIds,
          projectIds: stored.projectIds,
          recentFiles: stored.recentFiles,
          tokenHelpUrl: TOKEN_HELP_URL,
          ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
        }
      }
      return {
        connected: true,
        client,
        account: stored.account,
        teamIds: stored.teamIds,
        projectIds: stored.projectIds,
        recentFiles: stored.recentFiles,
        tokenHelpUrl: TOKEN_HELP_URL,
        ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
      }
    },

    async rememberFile(principalId, file) {
      const existing = await readStored(principalId)
      if (!existing) return
      const seenAt = deps.now().toISOString()
      const url = file.url ?? figmaNodeUrl(file.fileKey, undefined, file.name)
      const nextItem: MyFigmaRecentFileView = {
        fileKey: file.fileKey,
        name: file.name,
        url,
        ...(file.thumbnailUrl ? { thumbnailUrl: file.thumbnailUrl } : {}),
        ...(file.lastModified ? { lastModified: file.lastModified } : {}),
        seenAt,
      }
      const deduped = [
        nextItem,
        ...existing.recentFiles.filter((item) => item.fileKey !== file.fileKey),
      ].slice(0, MAX_RECENT_FILES)
      await kv.set(`${USER_FIGMA_PREFIX}${principalId}`, { ...existing, recentFiles: deduped })
    },

    async rememberKnownFile(meta) {
      const key = `${KNOWN_FILE_PREFIX}${meta.fileKey}`
      const existingParsed = knownFileSchema.safeParse(await kv.get(key))
      const existing = existingParsed.success ? existingParsed.data : undefined
      const jiraKeys = new Set(existing?.jiraKeys ?? [])
      if (meta.jiraKey) jiraKeys.add(meta.jiraKey.toUpperCase())
      const next: KnownFigmaFileMeta = {
        fileKey: meta.fileKey,
        ...((meta.name ?? existing?.name) ? { name: meta.name ?? existing?.name } : {}),
        ...((meta.seenByHandle ?? existing?.seenByHandle)
          ? { seenByHandle: meta.seenByHandle ?? existing?.seenByHandle }
          : {}),
        jiraKeys: [...jiraKeys].slice(0, 20),
        ...((meta.projectName ?? existing?.projectName)
          ? { projectName: meta.projectName ?? existing?.projectName }
          : {}),
        ...((meta.teamId ?? existing?.teamId) ? { teamId: meta.teamId ?? existing?.teamId } : {}),
        updatedAt: deps.now().toISOString(),
      }
      await kv.set(key, next, KNOWN_FILE_TTL_SECONDS)
    },

    async getKnownFile(fileKey) {
      const parsed = knownFileSchema.safeParse(await kv.get(`${KNOWN_FILE_PREFIX}${fileKey}`))
      return parsed.success ? parsed.data : undefined
    },
  }
}
