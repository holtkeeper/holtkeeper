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

import { atlassianCredentialFetch, atlassianPersonalFetch } from '../atlassian-limits.ts'
import type { ServerDeps } from '../context.ts'

const DEFAULTS_KEY = 'jira:qa:defaults'
const USER_JIRA_PREFIX = 'jira-user:'
const USER_MAP_PREFIX = 'jira-user-map:'
const EMAIL_MAP_PREFIX = 'jira-email-map:'
const CONNECTED_PRINCIPALS_KEY = 'jira:connected-principals'
const GLOBAL_CONF_PROBE_PREFIX = 'confluence:global-probe:'
const CONF_ACCESS_CACHE_PREFIX = 'conf-access:'
const MAP_TTL_SECONDS = 24 * 60 * 60
const CONF_PROBE_TTL_SECONDS = 15 * 60
const CONF_ACCESS_TTL_SECONDS = 10 * 60

const stringListSchema = z.array(z.string())
const boolProbeSchema = z.object({ ok: z.boolean() })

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

interface ResolvedSlackJiraActor {
  mode: 'personal' | 'bot-on-behalf'
  siteUrl: string
  flavor: 'cloud' | 'datacenter'
  tokenHelpUrl: string
  accountSettingsUrl?: string
  client: JiraClient
  botClient: JiraClient
  person?: JiraPerson
}

interface ConfluenceIndexingPool {
  mode: 'global' | 'user-pool' | 'none'
  siteUrl?: string
  clients: { sourceId: string; limiterKey?: string; client: ConfluenceRichClient }[]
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
  resolveGlobalJiraClient(): Promise<
    | { credentialId: string; siteUrl: string; flavor: 'cloud' | 'datacenter'; client: JiraClient }
    | undefined
  >
  resolveSlackJiraActor(input: {
    email?: string
    displayName?: string
    principal?: Principal
    basePublicUrl?: string
  }): Promise<ResolvedSlackJiraActor | undefined>
  resolveConfluenceIndexingPool(): Promise<ConfluenceIndexingPool>
  checkConfluenceAccessForActor(input: {
    pageId: string
    indexedBy?: string
    email?: string
    principal?: Principal
  }): Promise<boolean>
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
    const [secret, fetchImpl] = await Promise.all([
      deps.credentials.reveal(cred.id),
      atlassianCredentialFetch(deps, cred, deps.jiraFetch ?? fetch),
    ])
    const opts = parseJiraCredentialOptions(cred.options)
    return jiraClient({
      url: cred.url,
      auth:
        opts.authKind === 'basic'
          ? { kind: 'basic', email: opts.email, token: secret }
          : { kind: 'bearer', token: secret },
      ...(opts.flavor ? { flavor: opts.flavor } : {}),
      ...(projects ? { projects } : opts.projects ? { projects: opts.projects } : {}),
      fetch: fetchImpl,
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
    principalId: string,
    siteUrl: string,
    flavor: 'cloud' | 'datacenter',
    stored: z.infer<typeof storedUserJiraSchema>,
  ): Promise<JiraClient | undefined> => {
    try {
      const token = await deps.vault.open(stored.sealedToken)
      const fetchImpl = atlassianPersonalFetch(deps.limiter, principalId, deps.jiraFetch ?? fetch)
      return jiraClient({
        url: siteUrl,
        flavor,
        auth:
          stored.authKind === 'basic'
            ? { kind: 'basic', email: stored.email ?? '', token }
            : { kind: 'bearer', token },
        fetch: fetchImpl,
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
        const fetchImpl = atlassianPersonalFetch(
          deps.limiter,
          principal.id,
          deps.jiraFetch ?? fetch,
        )
        const client = jiraClient({
          url: site.siteUrl,
          flavor: site.flavor,
          auth:
            kind === 'basic'
              ? { kind: 'basic', email: email ?? '', token }
              : { kind: 'bearer', token },
          fetch: fetchImpl,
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
      const prevIds = stringListSchema.safeParse(await kv.get(CONNECTED_PRINCIPALS_KEY))
      const nextIds = new Set(prevIds.success ? prevIds.data : [])
      nextIds.add(principal.id)
      await kv.set(CONNECTED_PRINCIPALS_KEY, [...nextIds])
      return this.status(principal, basePublicUrl)
    },

    async disconnect(principal, basePublicUrl) {
      await kv.delete(`${USER_JIRA_PREFIX}${principal.id}`)
      const prevIds = stringListSchema.safeParse(await kv.get(CONNECTED_PRINCIPALS_KEY))
      if (prevIds.success && prevIds.data.includes(principal.id)) {
        await kv.set(
          CONNECTED_PRINCIPALS_KEY,
          prevIds.data.filter((id) => id !== principal.id),
        )
      }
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
        const personalClient = await openPersonalClient(
          principal.id,
          site.siteUrl,
          site.flavor,
          stored,
        )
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
            const fetchImpl = atlassianPersonalFetch(
              deps.limiter,
              principal.id,
              confluenceFetch ?? fetch,
            )
            const client = createConfluenceRichClient({
              url: site.siteUrl,
              flavor: site.flavor,
              auth:
                stored.authKind === 'basic'
                  ? { kind: 'basic', email: stored.email ?? '', token }
                  : { kind: 'bearer', token },
              cache: confluenceCache,
              viewerId: stored.account.id,
              fetch: fetchImpl,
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
        const [secret, fetchImpl] = await Promise.all([
          deps.credentials.reveal(confCred.id),
          atlassianCredentialFetch(deps, confCred, confluenceFetch ?? fetch),
        ])
        const client = createConfluenceRichClient({
          url: cleanUrl,
          flavor,
          auth:
            parsed.authKind === 'basic'
              ? { kind: 'basic', email: parsed.email, token: secret }
              : { kind: 'bearer', token: secret },
          cache: confluenceCache,
          viewerId: principal.id,
          fetch: fetchImpl,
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

    async resolveGlobalJiraClient() {
      const site = await activeSiteCredential()
      if (!site) return undefined
      const client = await resolveBotClient(site.credential).catch(() => undefined)
      if (!client) return undefined
      return {
        credentialId: site.credential.id,
        siteUrl: site.siteUrl,
        flavor: site.flavor,
        client,
      }
    },

    async resolveSlackJiraActor(input) {
      const site = await activeSiteCredential()
      if (!site) return undefined
      const publicUrl = input.basePublicUrl ?? deps.config.server?.publicUrl
      const accountSettingsUrl = accountSettingsUrlOf(publicUrl)
      const tokenHelpUrl = tokenHelpUrlOf(site.siteUrl, site.flavor)
      const botClient = await resolveBotClient(site.credential).catch(() => undefined)
      if (!botClient) return undefined

      if (input.principal) {
        const stored = await readStoredPersonal(input.principal.id, site.credential.id)
        if (stored) {
          const personalClient = await openPersonalClient(
            input.principal.id,
            site.siteUrl,
            site.flavor,
            stored,
          )
          if (personalClient) {
            return {
              mode: 'personal',
              siteUrl: site.siteUrl,
              flavor: site.flavor,
              tokenHelpUrl,
              ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
              client: personalClient,
              botClient,
              person: stored.account,
            }
          }
        }
      }

      const rawEmail = input.email?.trim()
      const lowerEmail = rawEmail?.toLowerCase()
      let person: JiraPerson | undefined
      if (lowerEmail) {
        const cacheKey = `${EMAIL_MAP_PREFIX}${site.credential.id}:${lowerEmail}`
        const cached = cachedPersonSchema.safeParse(await kv.get(cacheKey))
        if (cached.success) {
          person = cached.data.person ?? undefined
        } else {
          const found = await botClient.searchUsers(rawEmail!, 5).catch(() => [])
          person =
            found.find((p) => p.email?.toLowerCase() === lowerEmail) ??
            (found.length === 1 ? found[0] : undefined)
          await kv.set(cacheKey, { person: person ?? null }, MAP_TTL_SECONDS)
        }
      } else if (input.displayName?.trim() && input.displayName.trim().length >= 2) {
        const name = input.displayName.trim()
        const found = await botClient.searchUsers(name, 5).catch(() => [])
        const lowerName = name.toLowerCase()
        person =
          found.find((p) => p.displayName.toLowerCase() === lowerName) ??
          (found.length === 1 ? found[0] : undefined)
      }

      return {
        mode: 'bot-on-behalf',
        siteUrl: site.siteUrl,
        flavor: site.flavor,
        tokenHelpUrl,
        ...(accountSettingsUrl ? { accountSettingsUrl } : {}),
        client: botClient,
        botClient,
        ...(person ? { person } : {}),
      }
    },

    async resolveConfluenceIndexingPool() {
      const confluenceFetch = deps.confluenceFetch ?? deps.jiraFetch
      const allCreds = await deps.store.credentials.list()
      const confCred = allCreds.find((c) => c.kind === CONFLUENCE_CREDENTIAL_KIND)
      if (confCred) {
        try {
          const parsed = confluenceCredentialOptionsSchema.parse(confCred.options ?? {})
          const cleanUrl = confCred.url.replace(/\/+$/u, '')
          const flavor = parsed.flavor ?? detectFlavor(cleanUrl)
          const [secret, fetchImpl] = await Promise.all([
            deps.credentials.reveal(confCred.id),
            atlassianCredentialFetch(deps, confCred, confluenceFetch ?? fetch),
          ])
          const client = createConfluenceRichClient({
            url: cleanUrl,
            flavor,
            auth:
              parsed.authKind === 'basic'
                ? { kind: 'basic', email: parsed.email, token: secret }
                : { kind: 'bearer', token: secret },
            cache: confluenceCache,
            viewerId: 'global',
            fetch: fetchImpl,
          })
          const probeKey = `${GLOBAL_CONF_PROBE_PREFIX}${confCred.id}:${confCred.updatedAt ?? ''}`
          const cached = boolProbeSchema.safeParse(await kv.get(probeKey))
          const cooling = await deps.limiter
            ?.snapshot()
            .then((s) => {
              const until = s[confCred.id]?.coolDownUntil
              return Boolean(until && Date.parse(until) > deps.now().getTime())
            })
            .catch(() => false)
          if (cooling) {
            return {
              mode: 'global',
              siteUrl: cleanUrl,
              clients: [{ sourceId: 'global', limiterKey: confCred.id, client }],
            }
          }
          const ok = cached.success
            ? cached.data.ok
            : await client
                .listSpaces({ limit: 1 })
                .then(() => true)
                .catch(() => false)
          if (!cached.success) await kv.set(probeKey, { ok }, CONF_PROBE_TTL_SECONDS)
          if (ok) {
            return {
              mode: 'global',
              siteUrl: cleanUrl,
              clients: [{ sourceId: 'global', limiterKey: confCred.id, client }],
            }
          }
        } catch {
          // Fall through to global Jira credential or user pool.
        }
      }

      const site = await activeSiteCredential()
      if (site) {
        try {
          const opts = parseJiraCredentialOptions(site.credential.options)
          const [secret, fetchImpl] = await Promise.all([
            deps.credentials.reveal(site.credential.id),
            atlassianCredentialFetch(deps, site.credential, confluenceFetch ?? fetch),
          ])
          const client = createConfluenceRichClient({
            url: site.siteUrl,
            flavor: site.flavor,
            auth:
              opts.authKind === 'basic'
                ? { kind: 'basic', email: opts.email, token: secret }
                : { kind: 'bearer', token: secret },
            cache: confluenceCache,
            viewerId: 'global',
            fetch: fetchImpl,
          })
          const probeKey = `${GLOBAL_CONF_PROBE_PREFIX}${site.credential.id}:${site.credential.updatedAt ?? ''}`
          const cached = boolProbeSchema.safeParse(await kv.get(probeKey))
          const cooling = await deps.limiter
            ?.snapshot()
            .then((s) => {
              const until = s[site.credential.id]?.coolDownUntil
              return Boolean(until && Date.parse(until) > deps.now().getTime())
            })
            .catch(() => false)
          if (cooling) {
            return {
              mode: 'global',
              siteUrl: site.siteUrl,
              clients: [{ sourceId: 'global', limiterKey: site.credential.id, client }],
            }
          }
          const ok = cached.success
            ? cached.data.ok
            : await client
                .listSpaces({ limit: 1 })
                .then(() => true)
                .catch(() => false)
          if (!cached.success) await kv.set(probeKey, { ok }, CONF_PROBE_TTL_SECONDS)
          if (ok) {
            return {
              mode: 'global',
              siteUrl: site.siteUrl,
              clients: [{ sourceId: 'global', limiterKey: site.credential.id, client }],
            }
          }
        } catch {
          // Fall through to personal user token pool.
        }

        const ids = new Set<string>()
        const tracked = stringListSchema.safeParse(await kv.get(CONNECTED_PRINCIPALS_KEY))
        if (tracked.success) for (const id of tracked.data) ids.add(id)
        const users = await deps.store.users.listUsers().catch(() => [])
        for (const user of users) ids.add(user.id)

        const clients: ConfluenceIndexingPool['clients'] = []
        for (const principalId of ids) {
          // oxlint-disable-next-line no-await-in-loop -- bounded user pool discovery
          const stored = await readStoredPersonal(principalId, site.credential.id)
          if (!stored) continue
          try {
            // oxlint-disable-next-line no-await-in-loop -- vault reveal per connected token
            const token = await deps.vault.open(stored.sealedToken)
            const fetchImpl = atlassianPersonalFetch(
              deps.limiter,
              principalId,
              confluenceFetch ?? fetch,
            )
            const client = createConfluenceRichClient({
              url: site.siteUrl,
              flavor: site.flavor,
              auth:
                stored.authKind === 'basic'
                  ? { kind: 'basic', email: stored.email ?? '', token }
                  : { kind: 'bearer', token },
              cache: confluenceCache,
              viewerId: stored.account.id,
              fetch: fetchImpl,
            })
            clients.push({ sourceId: principalId, limiterKey: `jira-user:${principalId}`, client })
          } catch {
            // Skip unreadable tokens.
          }
        }
        if (clients.length) {
          return { mode: 'user-pool', siteUrl: site.siteUrl, clients }
        }
      }

      return { mode: 'none', clients: [] }
    },

    async checkConfluenceAccessForActor(input) {
      const subjectKey = input.principal?.id ?? input.email?.trim().toLowerCase() ?? 'anonymous'
      const cacheKey = `${CONF_ACCESS_CACHE_PREFIX}${subjectKey}:${input.pageId}`
      const cached = boolProbeSchema.safeParse(await kv.get(cacheKey))
      if (cached.success) return cached.data.ok

      let allowed = false
      if (input.principal) {
        const conf = await this.resolveConfluenceCaller(input.principal).catch(() => undefined)
        if (conf?.connected && conf.client) {
          allowed = await conf.client
            .getPageSummary(input.pageId, { refresh: true })
            .then(() => true)
            .catch(() => false)
          await kv.set(cacheKey, { ok: allowed }, CONF_ACCESS_TTL_SECONDS)
          return allowed
        }
      }

      const actorJira = await this.resolveSlackJiraActor({
        ...(input.email ? { email: input.email } : {}),
        ...(input.principal ? { principal: input.principal } : {}),
      }).catch(() => undefined)
      const accountId = actorJira?.person?.id
      if (!accountId) {
        await kv.set(cacheKey, { ok: false }, CONF_ACCESS_TTL_SECONDS)
        return false
      }

      const pool = await this.resolveConfluenceIndexingPool().catch(() => ({
        mode: 'none' as const,
        clients: [],
      }))
      const preferred =
        pool.clients.find((c) => c.sourceId === 'global') ??
        (input.indexedBy ? pool.clients.find((c) => c.sourceId === input.indexedBy) : undefined) ??
        pool.clients[0]
      if (!preferred) {
        await kv.set(cacheKey, { ok: false }, CONF_ACCESS_TTL_SECONDS)
        return false
      }
      const checked = await preferred.client
        .checkUserReadAccess(input.pageId, accountId)
        .catch(() => ({ allowed: false, isRestricted: true }))
      allowed = checked.allowed
      await kv.set(cacheKey, { ok: allowed }, CONF_ACCESS_TTL_SECONDS)
      return allowed
    },
  }
}
