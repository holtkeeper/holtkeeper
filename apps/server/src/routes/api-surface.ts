import { type Principal, can } from '@holtkeeper/access'
import type {
  CreateMcpTokenInput,
  CreateMcpTokenResult,
  McpTokenList,
  McpToolScope,
  McpPersonUsage,
  McpUsageOverview,
  PublicApiDiff,
  PublicApiPackageDetail,
  PublicApiMatch,
  PublicApiPackageList,
  PublicApiSearchResult,
  PublicApiSymbol,
  SecretReportingMode,
  UpdateMcpTokenInput,
} from '@holtkeeper/api'
import { apiSymbolKinds, isApiSymbolKind, renderPackage } from '@holtkeeper/api-surface'
import { CONFLUENCE_CREDENTIAL_KIND } from '@holtkeeper/confluence'
import type { RepoRef } from '@holtkeeper/forge'
import { JIRA_CREDENTIAL_KIND } from '@holtkeeper/issues-jira'
import { latestVersions, libraryApi } from '@holtkeeper/libraries'
import {
  DEFAULT_REPORTING_MODE,
  LICENSE_NAME,
  REPORT_TOOL,
  reportingModes,
} from '@holtkeeper/secret-reports'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import { type RepoFilter, cachedCatalog, createApiCatalog } from '../api-surface/catalog.ts'
import { handleMcpRequest } from '../api-surface/mcp.ts'
import {
  knownRepoChecker,
  repoArgChoices,
  repoArgResolver,
  repoLabel,
} from '../api-surface/repo-arg.ts'
import { type McpTokens, mcpToolScopes, mcpTokens } from '../api-surface/tokens.ts'
import { type McpPersonCalls, mcpUsage } from '../api-surface/usage.ts'
import { createUsageIndex } from '../api-surface/usages.ts'
import { askService } from '../ask.ts'
import { auditActorOf } from '../audit.ts'
import {
  type AppContext,
  type Env,
  type ServerDeps,
  authorize,
  forgeFor,
  principalOf,
  publicUrlOf,
  parseRepo,
  readBody,
} from '../context.ts'
import { createFleetCache } from '../fleet-cache.ts'
import { jiraToolsAccess } from '../jira-qa/tools-access.ts'
import {
  agentSummarize,
  githubClientFor,
  librariesConfigOf,
  libraryReader,
  ownPackageOf,
  ownPackageSource,
  serverLibraryDocs,
  visibleLibraries,
} from '../libraries.ts'
import { noteReviewJob } from '../mr-status.ts'
import { qaToolsAccess } from '../qa.ts'
import { releaseToolsAccess } from '../release-access.ts'
import { analyzerOffFilter } from '../repo-analyzers.ts'
import { requestReview } from '../review-gate.ts'
import { reviewToolsAccess } from '../review-status.ts'
import { secretReportsFor } from '../secret-reports.ts'
import { type CommitConventionsAccess, commitConventionsReader } from '../tools/commits.ts'
import { confluenceToolsAccess } from '../tools/confluence.ts'
import { figmaToolsAccess } from '../tools/figma.ts'
import type { LibraryIndex, PackageToolsContext } from '../tools/packages.ts'
import { storedStackTools } from '../tools/registry.ts'
import { userForgeTokens } from '../user-forge-token.ts'
import { canSee, catalogReach } from '../visibility.ts'
import { dependencyRoutes } from './dependencies.ts'
import { releaseCompareRoutes } from './release-compare.ts'
import { usageRoutes } from './usages.ts'

const GLOBAL = { kind: 'global' } as const

const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(80),
  expiresInDays: z.number().int().min(0).max(3650).default(90),
  secretReports: z.enum(reportingModes).optional(),
  disabledScopes: z.array(z.enum(mcpToolScopes)).max(mcpToolScopes.length).optional(),
})

const updateTokenSchema = z
  .object({
    secretReports: z.enum(reportingModes).optional(),
    disabledScopes: z.array(z.enum(mcpToolScopes)).max(mcpToolScopes.length).optional(),
  })
  .refine((v) => v.secretReports !== undefined || v.disabledScopes !== undefined, {
    message: 'secretReports or disabledScopes is required',
  })

const bearerToken = (request: Request) =>
  /^Bearer\s+hk_mcp_/i.test(request.headers.get('authorization') ?? '')

const clientOf = (request: Request) =>
  request.headers.get('user-agent')?.split(/\s+/)[0]?.slice(0, 60) || undefined

const requireName = (c: AppContext) => {
  const name = c.req.query('name')
  if (!name) throw new HTTPException(400, { message: 'name is required' })
  return name
}

const matches: readonly PublicApiMatch[] = ['exact', 'prefix', 'part', 'doc']
const SYMBOL_HISTORY = 20
const SYMBOL_HISTORY_MAX = 100

const kindParam = (c: AppContext) => {
  const kind = c.req.query('kind')
  if (!kind) return undefined
  if (!isApiSymbolKind(kind))
    throw new HTTPException(400, { message: `kind must be one of ${apiSymbolKinds.join(', ')}` })
  return kind
}

const matchParam = (c: AppContext) => {
  const match = c.req.query('match')
  if (!match) return undefined
  const found = matches.find((value) => value === match)
  if (!found)
    throw new HTTPException(400, { message: `match must be one of ${matches.join(', ')}` })
  return found
}

const historyLimit = (value: string | undefined) => {
  if (value === undefined) return SYMBOL_HISTORY
  const limit = Number(value)
  if (!/^\d+$/.test(value) || limit < 1 || limit > SYMBOL_HISTORY_MAX)
    throw new HTTPException(400, {
      message: `limit must be a whole number from 1 to ${SYMBOL_HISTORY_MAX}`,
    })
  return limit
}

const params = <K extends string>(c: AppContext, keys: readonly K[]) => {
  const found: Partial<Record<K, string>> = {}
  for (const key of keys) {
    const value = c.req.query(key)
    if (value) found[key] = value
  }
  return found
}

const resolveQuery = (c: AppContext) => {
  const version = c.req.query('version')
  const repo = c.req.query('repo')
  return { ...(version ? { version } : {}), ...(repo ? { repo } : {}) }
}

const analysesOf = (principal: Principal) => (repo: RepoRef) =>
  canSee(principal, 'analyses:read', repo)

/**
 * The API catalog built from `api-surface` records and the usage index built from `usages`
 * records: routes under `/api/api-surface` for the web UI, the MCP endpoint for agents, personal
 * access tokens for both and MCP call statistics.
 */
export function createApiSurface(deps: ServerDeps) {
  const { store, config } = deps
  const catalog = createApiCatalog({ analyses: store.analyses })
  const usages = createUsageIndex({ analyses: store.analyses })
  const cache = createFleetCache()
  const usage = mcpUsage({ ...(store.kv ? { kv: store.kv } : {}), now: deps.now })
  const tokens: McpTokens | undefined = store.kv
    ? mcpTokens({
        kv: store.kv,
        users: store.users,
        ...(deps.auth.principalFor && {
          principalFor: (id: string) => deps.auth.principalFor!(id),
        }),
        now: deps.now,
      })
    : undefined
  const reach = catalogReach(store.settings)
  const readable = async (principal: Principal) => (await reach(principal)).catalog
  const tokensOf = () => {
    if (!tokens) throw new HTTPException(503, { message: 'the store keeps no key-value state' })
    return tokens
  }
  const endpointOf = (c: AppContext) => `${publicUrlOf(deps, c)}/mcp`
  const secretReports = secretReportsFor(deps)
  const secretReportsInfo = secretReports
    ? { defaultMode: DEFAULT_REPORTING_MODE, licenseName: LICENSE_NAME }
    : undefined

  const labelRepo = repoLabel(() => deps.config)
  const conventions = commitConventionsReader({
    forgeOf: (forge) => forgeFor(config, forge),
    now: deps.now,
  })
  const commitContext = (principal: Principal): CommitConventionsAccess => ({
    conventions: async (value, commits) => {
      const separator = value.indexOf(':')
      if (separator < 1 || separator === value.length - 1) return undefined
      const repo = { forge: value.slice(0, separator), path: value.slice(separator + 1) }
      if (!config.forges[repo.forge] || !analysesOf(principal)(repo)) return undefined
      return conventions(repo, commits)
    },
  })

  const libraryContext = (principal: Principal, canRead: RepoFilter): LibraryIndex | undefined => {
    const artifacts = deps.artifacts
    if (!store.libraries || !artifacts) return undefined
    const libraries = visibleLibraries(
      store.libraries,
      libraryReader({ canRead, global: can(principal, 'analyses:read', GLOBAL) }),
    )
    const docs = serverLibraryDocs({
      libraries,
      artifacts,
      ...(store.kv ? { kv: store.kv } : {}),
      github: async () =>
        githubClientFor(
          deps.credentials,
          (await librariesConfigOf(store.settings))?.github,
          store.kv ? { kv: store.kv } : {},
        ),
      summarize: async (repo) => {
        const target = repo ? parseRepo(repo) : undefined
        if (!target || !deps.agentFor || !analysesOf(principal)(target)) return undefined
        if (!(await librariesConfigOf(store.settings))?.digests) return undefined
        const agent = await deps.agentFor(target)
        return agent ? agentSummarize(agent) : undefined
      },
      ownPackage: ownPackageOf(catalog, canRead),
      ownSource: ownPackageSource({
        catalog,
        filter: canRead,
        forgeOf: (name) => config.forges[name]?.create(),
        repoLabel: labelRepo,
      }),
    })
    return { docs, api: libraryApi({ store: libraries, artifacts }), store: libraries }
  }

  /** The `packages` tools context of one caller, as `/mcp` builds it, without the stack tools. */
  const packageContext = async (principal: Principal): Promise<PackageToolsContext> => {
    const scope = await reach(principal)
    const library = libraryContext(principal, scope.catalog)
    return {
      catalog,
      usages,
      store,
      canRead: scope.catalog,
      canReadSnippets: scope.snippets,
      canReadAnalyses: analysesOf(principal),
      canReadAudits: (repo) => canSee(principal, 'audits:read', repo),
      auditOff: () => analyzerOffFilter(store, (repo) => repo, 'audit'),
      ...(store.kv ? { latest: latestVersions(store.kv) } : {}),
      ...(library ? { library } : {}),
      forgeOf: (name) => config.forges[name]?.create(),
      repoLabel: labelRepo,
    }
  }

  const routes = new Hono<Env>()
  routes.route('/', usageRoutes({ catalog, usages, reach }))
  routes.route('/', releaseCompareRoutes(deps, { usages, reach, packageContext }))
  routes.route(
    '/',
    dependencyRoutes(deps, { catalog, usages, reach, libraryIndex: libraryContext, cache }),
  )

  routes.get('/api-surface/packages', async (c) => {
    const canRead = await readable(principalOf(c))
    const kind = kindParam(c)
    const query = {
      ...params(c, ['q', 'repo']),
      ...(kind ? { kind } : {}),
    }
    const list = await cachedCatalog(
      cache,
      catalog,
      canRead,
      `api-surface/packages?${new URLSearchParams(query).toString()}`,
      async () => catalog.packageList(canRead, query),
    )
    const indexedAt = catalog.indexedAt()
    return c.json<PublicApiPackageList>({ ...list, ...(indexedAt ? { indexedAt } : {}) })
  })

  routes.get('/api-surface/symbol', async (c) => {
    const pkg = c.req.query('package')
    const name = c.req.query('name')
    if (!pkg || !name) throw new HTTPException(400, { message: 'package and name are required' })
    const canRead = await readable(principalOf(c))
    const query = {
      package: pkg,
      name,
      ...params(c, ['subpath', 'version', 'repo']),
      limit: historyLimit(c.req.query('limit')),
    }
    const found = await cachedCatalog(
      cache,
      catalog,
      canRead,
      `api-surface/symbol?${new URLSearchParams({ ...query, limit: String(query.limit) }).toString()}`,
      async () => catalog.symbol(canRead, query),
    )
    if (!found) throw new HTTPException(404, { message: `no recorded symbol ${name} in ${pkg}` })
    return c.json<PublicApiSymbol>(found)
  })

  routes.get('/api-surface/package', async (c) => {
    const principal = principalOf(c)
    const name = requireName(c)
    const found = await catalog.resolve(await readable(principal), name, resolveQuery(c))
    if (!found) throw new HTTPException(404, { message: `no recorded version of ${name}` })
    return c.json<PublicApiPackageDetail>({
      repo: found.record.repo,
      ...(found.record.ref ? { ref: found.record.ref } : {}),
      analysisId: found.record.id,
      analyzedAt: found.record.createdAt,
      package: found.package,
      versions: found.versions,
      alsoIn: found.alsoIn,
      ...(found.removed ? { removed: found.removed } : {}),
    })
  })

  routes.get('/api-surface/package.md', async (c) => {
    const principal = principalOf(c)
    const name = requireName(c)
    const found = await catalog.resolve(await readable(principal), name, resolveQuery(c))
    if (!found) throw new HTTPException(404, { message: `no recorded version of ${name}` })
    const subpath = c.req.query('subpath')
    const markdown = renderPackage(found.package, {
      repo: `${found.record.repo.forge}:${found.record.repo.path}`,
      ...(found.record.ref ? { ref: found.record.ref } : {}),
      analyzedAt: found.record.createdAt,
      ...(subpath ? { subpath } : {}),
      ...(c.req.query('docs') === 'false' ? { docs: false } : {}),
    })
    return c.body(markdown, 200, { 'content-type': 'text/markdown; charset=utf-8' })
  })

  routes.get('/api-surface/diff', async (c) => {
    const principal = principalOf(c)
    const name = requireName(c)
    const from = c.req.query('from')
    const to = c.req.query('to')
    const repo = c.req.query('repo')
    const result = await catalog.diff(await readable(principal), name, {
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(repo ? { repo } : {}),
    })
    if (!result) throw new HTTPException(404, { message: `no two versions of ${name} to compare` })
    return c.json<PublicApiDiff>(result)
  })

  routes.get('/api-surface/search', async (c) => {
    const principal = principalOf(c)
    const kind = kindParam(c)
    const match = matchParam(c)
    const { facets, ...result } = await catalog.search(
      await readable(principal),
      c.req.query('q') ?? '',
      {
        ...params(c, ['package', 'repo', 'subpath']),
        ...(kind ? { kind } : {}),
        ...(match ? { match } : {}),
        limit: Math.min(Math.max(Number(c.req.query('limit')) || 30, 1), 100),
        facets: true,
      },
    )
    return c.json<PublicApiSearchResult>({
      ...result,
      facets: facets ?? { kinds: [], packages: [], repos: [], subpaths: [], matches: [] },
    })
  })

  routes.post('/api-surface/rescan', async (c) => {
    authorize(c, 'analyses:run', GLOBAL)
    await Promise.all([catalog.rescan(), usages.rescan()])
    return c.json({ indexedAt: catalog.indexedAt() })
  })

  routes.get('/api-surface/mcp/tokens', async (c) => {
    const principal = principalOf(c)
    const info = secretReportsInfo ? { secretReports: secretReportsInfo } : {}
    if (!tokens) return c.json<McpTokenList>({ tokens: [], available: false, ...info })
    return c.json<McpTokenList>({ tokens: await tokens.list(principal), available: true, ...info })
  })

  routes.post('/api-surface/mcp/tokens', async (c) => {
    const principal = principalOf(c)
    if (bearerToken(c.req.raw))
      throw new HTTPException(401, { message: 'tokens cannot issue tokens; sign in instead' })
    const input: CreateMcpTokenInput = await readBody(c, createTokenSchema)
    const result = await tokensOf().create(principal, {
      name: input.name,
      expiresInDays: input.expiresInDays ?? 90,
      ...(input.secretReports && { secretReports: input.secretReports }),
      ...(input.disabledScopes && { disabledScopes: input.disabledScopes }),
    })
    // The audit event leaves out the reporting choice: administrators read the audit log, and
    // nobody may learn who reports anonymously or not at all.
    c.set('audit', {
      action: 'mcp_token.create',
      target: { type: 'mcp_token', id: result.token.id },
      details: {
        name: result.token.name,
        ...(result.token.expiresAt ? { expiresAt: result.token.expiresAt } : {}),
      },
    })
    return c.json<CreateMcpTokenResult>(result, 201)
  })

  // Not audited at all (see `isAudited`): even the fact that someone changed their reporting
  // choice is theirs alone.
  routes.patch('/api-surface/mcp/tokens/:id', async (c) => {
    const principal = principalOf(c)
    if (bearerToken(c.req.raw))
      throw new HTTPException(401, { message: 'tokens cannot change tokens; sign in instead' })
    const input: UpdateMcpTokenInput = await readBody(c, updateTokenSchema)
    if (!(await tokensOf().updateToken(principal, c.req.param('id'), input)))
      throw new HTTPException(404, { message: 'no such token' })
    return c.body(null, 204)
  })

  routes.delete('/api-surface/mcp/tokens/:id', async (c) => {
    const principal = principalOf(c)
    if (bearerToken(c.req.raw))
      throw new HTTPException(401, { message: 'tokens cannot revoke tokens; sign in instead' })
    if (!(await tokensOf().revoke(principal, c.req.param('id'))))
      throw new HTTPException(404, { message: 'no such token' })
    c.set('audit', {
      action: 'mcp_token.delete',
      target: { type: 'mcp_token', id: c.req.param('id') },
    })
    return c.body(null, 204)
  })

  const describePerson = async (person: McpPersonCalls): Promise<McpPersonUsage> => {
    const activeTokens = tokens ? await tokens.active(person.id) : 0
    return { ...person, activeTokens }
  }

  routes.get('/api-surface/mcp/usage', async (c) => {
    const principal = principalOf(c)
    const days = Math.min(Math.max(Number(c.req.query('days')) || 30, 1), 90)
    const overview = await usage.overview({
      days,
      self: { id: principal.id, name: principal.name },
      everyone: can(principal, 'users:read', GLOBAL),
      endpoint: endpointOf(c),
    })
    const [people, me] = await Promise.all([
      Promise.all(overview.people.map(describePerson)),
      describePerson(overview.me),
    ])
    return c.json<McpUsageOverview>({ ...overview, people, me })
  })

  const asks = askService({
    config,
    settings: store.settings,
    aiUsage: store.aiUsage,
    ...(store.kv && { kv: store.kv }),
    ...(deps.askAgentFor && { agentFor: deps.askAgentFor }),
    canReadRepo: (principal, repo) => {
      const separator = repo.indexOf(':')
      const ref = { forge: repo.slice(0, separator), path: repo.slice(separator + 1) }
      if (!ref.forge || !ref.path || !config.forges[ref.forge]) return false
      return can(principal, 'repos:read', { kind: 'repo', repo: ref })
    },
    now: deps.now,
  })

  const resolveRepo = repoArgResolver(() => deps.config)
  const knownRepo = knownRepoChecker({
    analyses: store.analyses,
    configured: (forge) => config.forges[forge] !== undefined,
    forgeOf: (forge) => forgeFor(config, forge),
    now: deps.now,
  })
  /**
   * The existence check for one caller, limited to repositories their own grants cover: anything
   * else falls through to the tools' own "may not read" answers, so the check never tells which
   * repositories exist out of the caller's reach.
   */
  const repoExistsFor =
    (principal: Principal) =>
    async (value: string): Promise<string | undefined> => {
      const separator = value.indexOf(':')
      const repo = { forge: value.slice(0, separator), path: value.slice(separator + 1) }
      if (separator < 1 || !repo.path || !config.forges[repo.forge]) return undefined
      return canSee(principal, 'repos:read', repo) ? knownRepo(value) : value
    }

  const fromToken = new WeakMap<Principal, string>()
  const reportingOf = new WeakMap<Principal, SecretReportingMode>()
  const disabledScopesOf = new WeakMap<Principal, ReadonlySet<McpToolScope>>()
  const anonymousReports: ReadonlySet<string> = new Set([REPORT_TOOL])

  /** Serves `/mcp`; mount at the application root. */
  const mcp = async (c: AppContext) => {
    if (c.req.method !== 'POST')
      return c.json({ error: 'the MCP endpoint is stateless; POST JSON-RPC requests' }, 405, {
        allow: 'POST',
      })
    const principal = c.get('principal')
    if (!principal)
      return c.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32001,
            message: 'send Authorization: Bearer <token from Account › Connect agents>',
          },
        },
        401,
        { 'www-authenticate': 'Bearer realm="holtkeeper"' },
      )
    const client = clientOf(c.req.raw)
    const token = fromToken.get(principal)
    const scope = await reach(principal)
    const library = libraryContext(principal, scope.catalog)
    // Signed-in browsers (the tool reference) have no token and see the default choice.
    const reporting = reportingOf.get(principal) ?? DEFAULT_REPORTING_MODE
    const reports = secretReports?.accessFor(principal, reporting)
    const ask = await asks.accessFor(principal)
    const creds = await store.credentials.list()
    const hasJira = creds.some((cred) => cred.kind === JIRA_CREDENTIAL_KIND)
    const hasConfluence = hasJira || creds.some((cred) => cred.kind === CONFLUENCE_CREDENTIAL_KIND)
    const actor = auditActorOf(principal, deps.auth.name)
    const ownerUser = await store.users.getUser(principal.id).catch(() => undefined)
    const ownerPrincipal: Principal =
      (await deps.auth.principalFor?.(principal.id).catch(() => undefined)) ??
      (ownerUser ? { ...principal, grants: ownerUser.grants } : principal)
    const canActOnReview = (target: RepoRef) =>
      ownerPrincipal === principal && fromToken.has(principal)
        ? canSee(principal, 'analyses:read', target)
        : canSee(ownerPrincipal, 'analyses:run', target)
    const forgeTokens = userForgeTokens(deps)
    const qa = qaToolsAccess(deps, principal)
    const disabledScopes = disabledScopesOf.get(principal)
    return handleMcpRequest(c.req.raw, {
      ...(disabledScopes?.size ? { disabledScopes } : {}),
      ...(ask && { ask }),
      ...(hasJira && {
        jira: jiraToolsAccess(deps, principal, {
          publicUrl: publicUrlOf(deps, c),
          actor,
          qa,
          catalog,
          usages,
          repoLabel: labelRepo,
        }),
      }),
      ...(hasConfluence && {
        confluence: confluenceToolsAccess(deps, principal, {
          publicUrl: publicUrlOf(deps, c),
        }),
      }),
      figma: figmaToolsAccess(deps, principal, {
        publicUrl: publicUrlOf(deps, c),
        actor,
      }),
      resolveRepo,
      repoChoices: repoArgChoices(
        () => deps.config,
        (repo) => canSee(principal, 'repos:read', repo),
      ),
      repoLabel: labelRepo,
      repoExists: repoExistsFor(principal),
      qa,
      ...(reports && { secretReports: reports }),
      ...(reports?.mode === 'anonymous' && { unrecorded: anonymousReports }),
      ...(library ? { library } : {}),
      catalog,
      usages,
      usage,
      store,
      commits: commitContext(principal),
      releases: releaseToolsAccess(deps, {
        principal,
        canRead: (target) => canSee(principal, 'releases:read', target),
      }),
      reviews: reviewToolsAccess(
        {
          store,
          config,
          onQueued: (job) => noteReviewJob(deps, job),
          request: (repo, mergeRequest) =>
            requestReview(deps, repo, mergeRequest, {
              via: 'mcp',
              by: principal.name,
              actor,
            }),
          actorName: principal.name,
          actorId: principal.id,
          canAct: canActOnReview,
          personalForge: (repo) => forgeTokens.forgeFor(principal.id, repo),
          onPersonalUnauthorized: () => forgeTokens.markExpired(principal.id),
          auth: deps.auth,
          now: deps.now,
        },
        (target) => canSee(principal, 'analyses:read', target),
      ),
      principal,
      canRead: scope.catalog,
      canReadSnippets: scope.snippets,
      stack: storedStackTools(store.analyses, {
        canRead: scope.catalog,
        canDetail: analysesOf(principal),
        repoLabel: labelRepo,
      }),
      ...(store.kv ? { latest: latestVersions(store.kv) } : {}),
      canReadAnalyses: analysesOf(principal),
      canReadAudits: (repo) => canSee(principal, 'audits:read', repo),
      auditOff: () => analyzerOffFilter(store, (repo) => repo, 'audit'),
      forgeOf: (name) => config.forges[name]?.create(),
      ...(client ? { client } : {}),
      ...(token ? { token } : {}),
      now: deps.now,
    })
  }

  /**
   * The read-only principal of an MCP token, for requests to `/mcp` and reads of
   * `/api/api-surface/*` and `/api/dependencies*` that carry one and are otherwise anonymous.
   */
  const tokenPrincipal = async (request: Request, path: string) => {
    if (!tokens || !bearerToken(request)) return undefined
    const allowed =
      path === '/mcp' ||
      (request.method === 'GET' &&
        (path.startsWith('/api/api-surface/') ||
          path === '/api/dependencies' ||
          path.startsWith('/api/dependencies/')))
    const found = allowed ? await tokens.authenticate(request) : undefined
    if (!found) return undefined
    if (path !== '/mcp' && found.disabledScopes.includes('packages')) return undefined
    const principal = found.principal
    fromToken.set(principal, found.token)
    reportingOf.set(principal, found.secretReports)
    disabledScopesOf.set(principal, new Set(found.disabledScopes))
    return principal
  }

  return { routes, mcp, tokenPrincipal, secretReports, flush: usage.flush }
}
