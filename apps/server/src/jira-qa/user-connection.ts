import type { Principal } from '@holtkeeper/access'
import type { MyJiraAccountView, MyJiraConnectInput, MyJiraConnectionView } from '@holtkeeper/api'
import {
  CONFLUENCE_CREDENTIAL_KIND,
  type ConfluenceCache,
  type ConfluenceRichClient,
  confluenceCredentialOptionsSchema,
  createConfluenceRichClient,
  detectFlavor,
} from '@holtkeeper/confluence'
import {
  JIRA_CREDENTIAL_KIND,
  type JiraClient,
  type JiraPerson,
  isCloud,
  jiraClient,
  parseJiraCredentialOptions,
} from '@holtkeeper/issues-jira'
import { memoryJiraQa, type StoredCredential } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'

const DEFAULTS_KEY = 'jira:qa:defaults'
const USER_JIRA_PREFIX = 'jira-user:'
const USER_MAP_PREFIX = 'jira-user-map:'
const MAP_TTL_SECONDS = 24 * 60 * 60

const storedUserJiraSchema = z.object({
  credentialId: z.string(),
  authKind: z.enum(['basic', 'bearer']),
  email: z.string().optional(),
  sealedToken: z.string(),
  account: z.object({
    id: z.string(),
    username: z.string().optional(),
    displayName: z.string(),
    email: z.string().optional(),
    avatarUrl: z.string().optional(),
  }),
  connectedAt: z.string(),
})

const storedDefaultsSchema = z
  .object({
    credentialId: z.string().optional(),
  })
  .passthrough()

const cachedPersonSchema = z.object({
  person: z
    .object({
      id: z.string(),
      username: z.string().optional(),
      displayName: z.string(),
      email: z.string().optional(),
      avatarUrl: z.string().optional(),
    })
    .nullable(),
})

export class UserJiraInputError extends Error {}
export class UserJiraNotConfiguredError extends Error {}

export interface ResolvedJiraCaller {
  mode: 'personal' | 'shared'
  siteUrl: string
  flavor: 'cloud' | 'datacenter'
  tokenHelpUrl: string
  accountSettingsUrl?: string
  defaultEmail?: string
  client: JiraClient
  me?: JiraPerson
  allowedProjects?: readonly string[]
}

export interface ResolvedConfluenceCaller {
  configured: boolean
  connected: boolean
  siteUrl: string
  flavor: 'cloud' | 'datacenter'
  tokenHelpUrl: string
  accountSettingsUrl?: string
  defaultEmail?: string
  me?: JiraPerson
  client?: ConfluenceRichClient
}

export interface UserJiraService {
  status(principal: Principal, basePublicUrl?: string): Promise<MyJiraConnectionView>
  connect(
    principal: Principal,
    input: MyJiraConnectInput,
    basePublicUrl?: string,
  ): Promise<MyJiraConnectionView>
  disconnect(principal: Principal, basePublicUrl?: string): Promise<MyJiraConnectionView>
  resolveCaller(
    principal: Principal,
    basePublicUrl?: string,
  ): Promise<ResolvedJiraCaller | undefined>
  resolveConfluenceCaller(
    principal: Principal,
    basePublicUrl?: string,
  ): Promise<ResolvedConfluenceCaller | undefined>
}

const services = new WeakMap<ServerDeps, UserJiraService>()

const tokenHelpUrlOf = (siteUrl: string, flavor: 'cloud' | 'datacenter'): string =>
  flavor === 'cloud'
    ? 'https://id.atlassian.com/manage-profile/security/api-tokens'
    : `${siteUrl.replace(/\/+$/u, '')}/secure/ViewProfile.jspa`

const accountSettingsUrlOf = (basePublicUrl?: string): string | undefined => {
  const clean = basePublicUrl?.replace(/\/+$/u, '')
  return clean ? `${clean}/account/agents#jira` : undefined
}

const toAccountView = (person: JiraPerson): MyJiraAccountView => ({
  id: person.id,
  ...(person.username ? { username: person.username } : {}),
  displayName: person.displayName,
  ...(person.email ? { email: person.email } : {}),
  ...(person.avatarUrl ? { avatarUrl: person.avatarUrl } : {}),
})

export function userJiraServiceFor(deps: ServerDeps): UserJiraService {
  const existing = services.get(deps)
  if (existing) return existing
  const created = createUserJiraService(deps)
  services.set(deps, created)
  return created
}

function createUserJiraService(deps: ServerDeps): UserJiraService {
  const kv = deps.store.kv ?? memoryStore().kv!
  const fallbackJiraQa = memoryJiraQa()
  const jiraQa = () => deps.store.jiraQa ?? fallbackJiraQa
  const confluenceCache: ConfluenceCache = {
    get: (key) => kv.get(key),
    set: (key, value, ttlSeconds) => kv.set(key, value, ttlSeconds),
    delete: (key) => kv.delete(key),
  }

  const activeSiteCredential = async (): Promise<
    | {
        credential: StoredCredential
        siteUrl: string
        flavor: 'cloud' | 'datacenter'
        configuredProjects?: readonly string[]
      }
    | undefined
  > => {
    const all = (await deps.store.credentials.list()).filter((c) => c.kind === JIRA_CREDENTIAL_KIND)
    if (!all.length) return undefined
    const defaultsRaw = storedDefaultsSchema.safeParse(await kv.get(DEFAULTS_KEY))
    const wantedId = defaultsRaw.success ? defaultsRaw.data.credentialId : undefined
    const chosen = (wantedId ? all.find((c) => c.id === wantedId) : undefined) ?? all[0]!
    try {
      const opts = parseJiraCredentialOptions(chosen.options)
      const parsedUrl = new URL(chosen.url.replace(/\/+$/u, ''))
      const flavor = opts.flavor ?? (isCloud(parsedUrl) ? 'cloud' : 'datacenter')
      return {
        credential: chosen,
        siteUrl: parsedUrl.href.replace(/\/+$/u, ''),
        flavor,
        ...(opts.projects?.length ? { configuredProjects: opts.projects } : {}),
      }
    } catch {
      return undefined
    }
  }

  const sharedAllowedProjects = async (
    credentialId: string,
    configuredProjects?: readonly string[],
  ): Promise<string[]> => {
    const boards = await jiraQa().listBoards(credentialId)
    const activeKeys = new Set<string>()
    for (const board of boards) {
      if (board.enabled && board.projectKey) activeKeys.add(board.projectKey)
    }
    if (activeKeys.size > 0) {
      if (configuredProjects?.length) {
        const allow = new Set(configuredProjects)
        return [...activeKeys].filter((key) => allow.has(key))
      }
      return [...activeKeys]
    }
    return configuredProjects?.length ? [...configuredProjects] : []
  }

  const callerKnownIdentity = async (principal: Principal) => {
    const [user, identities] = await Promise.all([
      deps.store.users.getUser(principal.id).catch(() => undefined),
      deps.store.users.listIdentities(principal.id).catch(() => []),
    ])
    const email = user?.email ?? identities.find((item) => item.email)?.email
    const username = identities.find((item) => item.username)?.username
    return {
      ...(email ? { email } : {}),
      ...(username ? { username } : {}),
      name: user?.name ?? principal.name,
    }
  }

  const resolveBotClient = async (
    cred: StoredCredential,
    projects?: readonly string[],
  ): Promise<JiraClient> => {
    const secret = await deps.credentials.reveal(cred.id)
    const opts = parseJiraCredentialOptions(cred.options)
    return jiraClient({
      url: cred.url,
      auth:
        opts.authKind === 'basic'
          ? { kind: 'basic', email: opts.email, token: secret }
          : { kind: 'bearer', token: secret },
      ...(opts.flavor ? { flavor: opts.flavor } : {}),
      ...(projects ? { projects } : opts.projects ? { projects: opts.projects } : {}),
      ...(deps.jiraFetch ? { fetch: deps.jiraFetch } : {}),
    })
  }

  const mapUserViaBot = async (
    credentialId: string,
    principal: Principal,
    botUnscoped: JiraClient,
  ): Promise<JiraPerson | undefined> => {
    const cacheKey = `${USER_MAP_PREFIX}${credentialId}:${principal.id}`
    const cached = cachedPersonSchema.safeParse(await kv.get(cacheKey))
    if (cached.success) return cached.data.person ?? undefined

    const known = await callerKnownIdentity(principal)
    const candidates = [known.email, known.username, known.name].filter((item): item is string =>
      Boolean(item && item.trim().length >= 2),
    )
    let matched: JiraPerson | undefined
    for (const candidate of candidates) {
      // oxlint-disable-next-line no-await-in-loop -- stop at the first precise match
      const found = await botUnscoped.searchUsers(candidate, 5).catch(() => [])
      if (!found.length) continue
      const lower = candidate.toLowerCase()
      matched =
        found.find(
          (person) =>
            person.email?.toLowerCase() === lower ||
            person.username?.toLowerCase() === lower ||
            person.displayName.toLowerCase() === lower,
        ) ?? (found.length === 1 ? found[0] : undefined)
      if (matched) break
    }
    await kv.set(cacheKey, { person: matched ?? null }, MAP_TTL_SECONDS)
    return matched
  }

  const readStoredPersonal = async (principalId: string, credentialId: string) => {
    const parsed = storedUserJiraSchema.safeParse(await kv.get(`${USER_JIRA_PREFIX}${principalId}`))
    if (!parsed.success || parsed.data.credentialId !== credentialId) return undefined
    return parsed.data
  }

  const openPersonalClient = async (
    siteUrl: string,
    flavor: 'cloud' | 'datacenter',
    stored: z.infer<typeof storedUserJiraSchema>,
  ): Promise<JiraClient | undefined> => {
    try {
      const token = await deps.vault.open(stored.sealedToken)
      return jiraClient({
        url: siteUrl,
        flavor,
        auth:
          stored.authKind === 'basic'
            ? { kind: 'basic', email: stored.email ?? '', token }
            : { kind: 'bearer', token },
        ...(deps.jiraFetch ? { fetch: deps.jiraFetch } : {}),
      })
    } catch {
      return undefined
    }
  }

  return {
    async status(principal, basePublicUrl) {
      const publicUrl = basePublicUrl ?? deps.config.server?.publicUrl
      const accountSettingsUrl = accountSettingsUrlOf(publicUrl)
      const known = await callerKnownIdentity(principal)
      const site = await activeSiteCredential()
      if (!site) {
        return {
          configured: false,
          ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
          ...(known.email ? { defaultEmail: known.email } : {}),
          connected: false,
          fallbackProjects: [],
        }
      }
      const fallbackProjects = await sharedAllowedProjects(
        site.credential.id,
        site.configuredProjects,
      )
      const tokenHelpUrl = tokenHelpUrlOf(site.siteUrl, site.flavor)
      const stored = await readStoredPersonal(principal.id, site.credential.id)
      let fallbackAccount: MyJiraAccountView | undefined
      if (!stored) {
        const botClient = await resolveBotClient(site.credential).catch(() => undefined)
        const person = botClient
          ? await mapUserViaBot(site.credential.id, principal, botClient)
          : undefined
        if (person) fallbackAccount = toAccountView(person)
      }
      return {
        configured: true,
        siteUrl: site.siteUrl,
        flavor: site.flavor,
        tokenHelpUrl,
        ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
        ...(stored?.email
          ? { defaultEmail: stored.email }
          : known.email
            ? { defaultEmail: known.email }
            : {}),
        connected: Boolean(stored),
        ...(stored ? { connectedAt: stored.connectedAt, account: stored.account } : {}),
        ...(fallbackAccount ? { fallbackAccount } : {}),
        fallbackProjects,
      }
    },

    async connect(principal, input, basePublicUrl) {
      const site = await activeSiteCredential()
      if (!site) {
        throw new UserJiraNotConfiguredError(
          'No Jira integration is configured in Holtkeeper yet. Ask an administrator to add a Jira credential in Settings › Integrations.',
        )
      }
      const token = input.token.trim()
      if (!token)
        throw new UserJiraInputError('Enter your Jira API token or personal access token.')
      const known = await callerKnownIdentity(principal)
      const email = input.email?.trim() || known.email?.trim()

      let authKind: 'basic' | 'bearer' = site.flavor === 'cloud' && email ? 'basic' : 'bearer'

      const verify = async (kind: 'basic' | 'bearer') => {
        const client = jiraClient({
          url: site.siteUrl,
          flavor: site.flavor,
          auth:
            kind === 'basic'
              ? { kind: 'basic', email: email ?? '', token }
              : { kind: 'bearer', token },
          ...(deps.jiraFetch ? { fetch: deps.jiraFetch } : {}),
        })
        return client.currentUser()
      }

      let me: Awaited<ReturnType<typeof verify>>
      try {
        me = await verify(authKind)
      } catch (firstError) {
        const fallbackKind: 'basic' | 'bearer' | undefined =
          authKind === 'basic' ? 'bearer' : email ? 'basic' : undefined
        if (fallbackKind) {
          try {
            authKind = fallbackKind
            me = await verify(fallbackKind)
          } catch {
            const msg = firstError instanceof Error ? firstError.message : String(firstError)
            throw new UserJiraInputError(`Could not verify Jira token: ${msg}`)
          }
        } else {
          const msg = firstError instanceof Error ? firstError.message : String(firstError)
          throw new UserJiraInputError(`Could not verify Jira token: ${msg}`)
        }
      }

      const sealedToken = await deps.vault.seal(token)
      const record: z.infer<typeof storedUserJiraSchema> = {
        credentialId: site.credential.id,
        authKind,
        ...(authKind === 'basic' && email ? { email } : {}),
        sealedToken,
        account: {
          id: me.id,
          ...(me.username ? { username: me.username } : {}),
          displayName: me.displayName,
          ...(me.email ? { email: me.email } : email ? { email } : {}),
          ...(me.avatarUrl ? { avatarUrl: me.avatarUrl } : {}),
        },
        connectedAt: deps.now().toISOString(),
      }
      await kv.set(`${USER_JIRA_PREFIX}${principal.id}`, record)
      return this.status(principal, basePublicUrl)
    },

    async disconnect(principal, basePublicUrl) {
      await kv.delete(`${USER_JIRA_PREFIX}${principal.id}`)
      return this.status(principal, basePublicUrl)
    },

    async resolveCaller(principal, basePublicUrl) {
      const site = await activeSiteCredential()
      if (!site) return undefined
      const publicUrl = basePublicUrl ?? deps.config.server?.publicUrl
      const accountSettingsUrl = accountSettingsUrlOf(publicUrl)
      const tokenHelpUrl = tokenHelpUrlOf(site.siteUrl, site.flavor)
      const known = await callerKnownIdentity(principal)

      const stored = await readStoredPersonal(principal.id, site.credential.id)
      if (stored) {
        const personalClient = await openPersonalClient(site.siteUrl, site.flavor, stored)
        if (personalClient) {
          return {
            mode: 'personal',
            siteUrl: site.siteUrl,
            flavor: site.flavor,
            tokenHelpUrl,
            ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
            ...(stored.email
              ? { defaultEmail: stored.email }
              : known.email
                ? { defaultEmail: known.email }
                : {}),
            client: personalClient,
            me: stored.account,
          }
        }
      }

      const allowedProjects = await sharedAllowedProjects(
        site.credential.id,
        site.configuredProjects,
      )
      const unscopedBot = await resolveBotClient(site.credential)
      const scopedBot = await resolveBotClient(site.credential, allowedProjects)
      const mapped = await mapUserViaBot(site.credential.id, principal, unscopedBot).catch(
        () => undefined,
      )
      return {
        mode: 'shared',
        siteUrl: site.siteUrl,
        flavor: site.flavor,
        tokenHelpUrl,
        ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
        ...(known.email ? { defaultEmail: known.email } : {}),
        client: scopedBot,
        ...(mapped ? { me: mapped } : {}),
        allowedProjects,
      }
    },

    async resolveConfluenceCaller(principal, basePublicUrl) {
      const publicUrl = basePublicUrl ?? deps.config.server?.publicUrl
      const accountSettingsUrl = accountSettingsUrlOf(publicUrl)
      const known = await callerKnownIdentity(principal)
      const confluenceFetch = deps.confluenceFetch ?? deps.jiraFetch
      const site = await activeSiteCredential()

      if (site) {
        const tokenHelpUrl = tokenHelpUrlOf(site.siteUrl, site.flavor)
        const stored = await readStoredPersonal(principal.id, site.credential.id)
        if (stored) {
          try {
            const token = await deps.vault.open(stored.sealedToken)
            const client = createConfluenceRichClient({
              url: site.siteUrl,
              flavor: site.flavor,
              auth:
                stored.authKind === 'basic'
                  ? { kind: 'basic', email: stored.email ?? '', token }
                  : { kind: 'bearer', token },
              cache: confluenceCache,
              viewerId: stored.account.id,
              ...(confluenceFetch ? { fetch: confluenceFetch } : {}),
            })
            return {
              configured: true,
              connected: true,
              siteUrl: site.siteUrl,
              flavor: site.flavor,
              tokenHelpUrl,
              ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
              ...(stored.email
                ? { defaultEmail: stored.email }
                : known.email
                  ? { defaultEmail: known.email }
                  : {}),
              me: stored.account,
              client,
            }
          } catch {
            // Fall through to disconnected state when sealed token cannot be opened.
          }
        }
        return {
          configured: true,
          connected: false,
          siteUrl: site.siteUrl,
          flavor: site.flavor,
          tokenHelpUrl,
          ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
          ...(known.email ? { defaultEmail: known.email } : {}),
        }
      }

      const confCred = (await deps.store.credentials.list()).find(
        (c) => c.kind === CONFLUENCE_CREDENTIAL_KIND,
      )
      if (!confCred) return undefined
      try {
        const parsed = confluenceCredentialOptionsSchema.parse(confCred.options ?? {})
        const cleanUrl = confCred.url.replace(/\/+$/u, '')
        const flavor = parsed.flavor ?? detectFlavor(cleanUrl)
        const tokenHelpUrl = tokenHelpUrlOf(cleanUrl, flavor)
        const secret = await deps.credentials.reveal(confCred.id)
        const client = createConfluenceRichClient({
          url: cleanUrl,
          flavor,
          auth:
            parsed.authKind === 'basic'
              ? { kind: 'basic', email: parsed.email, token: secret }
              : { kind: 'bearer', token: secret },
          cache: confluenceCache,
          viewerId: principal.id,
          ...(confluenceFetch ? { fetch: confluenceFetch } : {}),
        })
        return {
          configured: true,
          connected: true,
          siteUrl: cleanUrl,
          flavor,
          tokenHelpUrl,
          ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
          ...(known.email ? { defaultEmail: known.email } : {}),
          client,
        }
      } catch {
        return undefined
      }
    },
  }
}
