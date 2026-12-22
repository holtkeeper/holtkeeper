import type { Principal } from '@holtkeeper/access'
import {
  type McpExtraContent,
  type McpResource,
  type McpToolUiMeta,
  type RegistryToolset,
  ToolError,
  capText,
} from '@holtkeeper/agent-tools'
import type { ForbiddenError, McpToolScope } from '@holtkeeper/api'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'

import { ForbiddenException, ForbiddenToolError } from '../context.ts'
import { ASK_TOOL } from '../tools/ask.ts'
import { type McpToolsetsContext, mcpToolsets } from '../tools/registry.ts'
import type { McpUsage } from './usage.ts'

/** Longest text a tool returns over MCP; agents get a hint to narrow the request instead. */
const maxText = 80_000

const text = (value: string, narrow?: string, extraContent?: readonly McpExtraContent[]) => ({
  content: [
    {
      type: 'text' as const,
      text: capText(value, maxText, narrow ? `narrow the request: ${narrow}` : undefined),
    },
    ...(extraContent ?? []),
  ],
})

const toolMetaOf = (ui: McpToolUiMeta | undefined): Record<string, unknown> | undefined => {
  if (!ui) return undefined
  return {
    ui: {
      ...(ui.resourceUri ? { resourceUri: ui.resourceUri } : {}),
      ...(ui.visibility ? { visibility: [...ui.visibility] } : {}),
    },
    ...(ui.resourceUri ? { 'ui/resourceUri': ui.resourceUri } : {}),
  }
}

/** Who calls the MCP endpoint, for usage statistics. */
export interface McpCaller {
  principal: Principal
  /** Id of the MCP token the request authenticated with. */
  token?: string
  /** First word of the client's User-Agent. */
  client?: string
  usage: Pick<McpUsage, 'record'>
  /**
   * Tools whose calls leave no trace: not counted in usage statistics, not even as a total, so
   * nothing ties them to the caller (anonymous secret reports).
   */
  unrecorded?: ReadonlySet<string>
  now: () => Date
}

/**
 * An MCP server serving `toolsets`: every tool under its own name and input schema, annotated
 * read-only unless it writes, with server instructions joined from the toolsets. A `ToolError`
 * reaches the client as it is, other failures as `Failed: <message>`; a missing permission
 * (`ForbiddenToolError`, `ForbiddenException`) also carries the `ForbiddenError` body as
 * `structuredContent`. Every call is recorded in `caller.usage` except calls of
 * `caller.unrecorded` tools. A tool gets the request's abort signal and, when the client sent a
 * progress token, a `progress` that reaches it as `notifications/progress` (on streamed
 * responses only).
 */
export function registryServer(toolsets: readonly RegistryToolset[], caller: McpCaller): McpServer {
  const uiResources = toolsets.flatMap((toolset): readonly McpResource[] => toolset.resources ?? [])
  const server = new McpServer(
    { name: 'holtkeeper', version: '1.0.0' },
    {
      instructions: toolsets
        .flatMap((toolset) => (toolset.instructions ? [toolset.instructions] : []))
        .join(' '),
      ...(uiResources.length > 0
        ? {
            capabilities: {
              extensions: {
                'io.modelcontextprotocol/ui': {
                  mimeTypes: ['text/html;profile=mcp-app'],
                },
              },
            },
          }
        : {}),
    },
  )

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the SDK's overloads infer arguments from its own zod typings; it validates them against the shape
  const register = server.registerTool.bind(server) as unknown as (
    name: string,
    config: {
      description: string
      inputSchema: z.ZodRawShape
      annotations: Record<string, boolean>
      _meta?: Record<string, unknown>
    },
    callback: (
      args: Record<string, unknown>,
      extra: {
        signal: AbortSignal
        _meta?: { progressToken?: string | number }
        sendNotification: (notification: {
          method: 'notifications/progress'
          params: { progressToken: string | number; progress: number; message: string }
        }) => Promise<void>
      },
    ) => Promise<
      ReturnType<typeof text> & {
        isError?: boolean
        structuredContent?: ForbiddenError | Record<string, unknown>
        _meta?: Record<string, unknown>
      }
    >,
  ) => void

  const seenResources = new Set<string>()
  for (const res of uiResources) {
    if (seenResources.has(res.uri)) continue
    seenResources.add(res.uri)
    server.registerResource(
      res.name,
      res.uri,
      {
        ...(res.title ? { title: res.title } : {}),
        ...(res.description ? { description: res.description } : {}),
        mimeType: res.mimeType,
        ...(res.meta ? { _meta: res.meta } : {}),
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: res.mimeType,
            text: await res.read(),
            ...(res.meta ? { _meta: res.meta } : {}),
          },
        ],
      }),
    )
  }

  for (const tool of toolsets.flatMap((toolset) => toolset.tools)) {
    const meta = toolMetaOf(tool.ui)
    register(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.input.shape,
        annotations: { readOnlyHint: tool.readOnly ?? true, openWorldHint: false },
        ...(meta ? { _meta: meta } : {}),
      },
      async (args, extra) => {
        const started = performance.now()
        // oxlint-disable-next-line no-underscore-dangle -- the field's name in the MCP protocol
        const progressToken = extra._meta?.progressToken
        let steps = 0
        const progress =
          progressToken === undefined
            ? undefined
            : (message: string) => {
                steps += 1
                void extra
                  .sendNotification({
                    method: 'notifications/progress',
                    params: { progressToken, progress: steps, message },
                  })
                  .catch(() => {})
              }
        let ok = true
        const record = () => {
          const subject = tool.subject?.(args)
          caller.usage.record({
            at: caller.now().toISOString(),
            tool: tool.name,
            principal: caller.principal.id,
            name: caller.principal.name,
            ...(caller.client ? { client: caller.client } : {}),
            ...(caller.token ? { token: caller.token } : {}),
            ...(subject ? { subject } : {}),
            ok,
            durationMs: Math.round(performance.now() - started),
          })
        }
        try {
          const ctx = {
            dir: process.cwd(),
            signal: extra.signal,
            ...(progress && { progress }),
          }
          if (tool.runMcp) {
            const rich = await tool.runMcp(args, ctx)
            return {
              ...text(rich.text, tool.narrow, rich.extraContent),
              ...(rich.structuredContent ? { structuredContent: rich.structuredContent } : {}),
              ...(meta ? { _meta: meta } : {}),
            }
          }
          return text(await tool.run(args, ctx), tool.narrow)
        } catch (error) {
          ok = false
          const message = error instanceof Error ? error.message : String(error)
          const missing =
            error instanceof ForbiddenToolError || error instanceof ForbiddenException
              ? error.missing
              : undefined
          return {
            ...text(error instanceof ToolError || missing ? message : `Failed: ${message}`),
            ...(missing && { structuredContent: { error: message, missing } }),
            isError: true,
          }
        } finally {
          if (!caller.unrecorded?.has(tool.name)) record()
        }
      },
    )
  }

  return server
}

/** Everything the MCP endpoint needs for one request. */
export type McpRequestContext = McpToolsetsContext & McpCaller

/** Tools slow enough that their calls are answered as an event stream carrying progress. */
const STREAMED_TOOLS: ReadonlySet<string> = new Set([ASK_TOOL])

/** How often a streamed response sends a keep-alive comment while its tool runs. */
const STREAM_KEEP_ALIVE_MS = 4000

/** Tools this server no longer offers, with what to call instead. */
const RETIRED_TOOLS: Readonly<Record<string, string>> = {
  packages: '`package_search`, `package_inspect`, or `package_changes`',
  reviews: 'code_review',
  jira: '`jira_read` or `jira_write`',
  confluence: '`confluence_read` or `confluence_write`',
  figma: '`figma_inspect`, `figma_export`, or `figma_find`',
  security: 'report_secret_exposure',
  find_packages: 'package_search',
  package_location: 'package_inspect with `mode: "location"`',
  package_api: 'package_inspect with `mode: "api"`',
  package_usage: 'package_inspect with `mode: "usage"`',
  package_docs: 'package_inspect with `mode: "docs"`',
  package_source: 'package_inspect with `mode: "source"`',
  evaluate_dependency: 'package_inspect with `mode: "evaluate"`',
  list_packages: 'package_search',
  search_symbols: 'package_search',
  repo_packages: 'package_search with `repo`',
  get_package_api: 'package_inspect with `mode: "api"`',
  get_symbol: 'package_inspect with `mode: "api"` and `symbol`',
  list_versions: 'package_changes',
  library_versions: 'package_changes',
  diff_versions: 'package_changes with `from` and `to`',
  library_changes: 'package_changes with `from` and `to`',
  upgrade_impact: 'package_changes with `from` and `to`',
  find_usages: 'package_inspect with `mode: "usage"` and `export` or `code: true`',
  who_uses: 'package_inspect with `mode: "usage"`',
  search_library_docs: 'package_inspect with `mode: "docs"` and `query`',
  read_library_doc: 'package_inspect with `mode: "docs"` and `path`',
  search_library_issues: 'package_inspect with `mode: "docs"` and `issues: true`',
  library_source: 'package_inspect with `mode: "source"`',
  check_commit_message: 'commits',
  commit_conventions: 'commits',
  review_status: 'code_review with `statusOnly: true`',
  jira_issues: 'jira_read with `action: "search"`',
  jira_issue: 'jira_read with `action: "get"`',
  jira_account: 'Holtkeeper Account › Connect agents settings (token setup moved out of MCP)',
  figma_account: 'Holtkeeper Account › Connect agents settings (token setup moved out of MCP)',
  qa_tasks: 'jira_read with `action: "recent_activity"`',
  qa_task: 'jira_read with `action: "changes"`',
  release_rules: 'releases with `action: "rules"`',
  release_status: 'releases with `action: "status"`',
  release_changes: 'releases with `action: "changes"`',
}

const RULES_REMOVED =
  'Removed: rules are read by the review bot only; read REVIEW.md / AGENTS.md in the repository.'

/** Tools this server no longer offers and that nothing replaces, with what to do instead. */
const REMOVED_TOOLS: Readonly<Record<string, string>> = {
  repo_rules: RULES_REMOVED,
  get_rule: RULES_REMOVED,
  search_knowledge: RULES_REMOVED,
  propose_learning: RULES_REMOVED,
}

const toolCall = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.literal('tools/call'),
  params: z.object({ name: z.string() }),
})

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const objectArguments = (message: unknown): unknown => {
  if (!isPlainObject(message) || message.method !== 'tools/call') return message
  const params = message.params
  if (!isPlainObject(params) || typeof params.arguments !== 'string') return message
  const raw = params.arguments.trim()
  let parsed: unknown = {}
  if (raw) {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return message
    }
  }
  return isPlainObject(parsed) ? { ...message, params: { ...params, arguments: parsed } } : message
}

/**
 * `request` with tool call arguments a client sent as a JSON string (`"{\"key\":\"ABC-1\"}"`)
 * turned into the object MCP expects; some clients and models stringify them. Anything else is
 * left as it is.
 */
function withObjectArguments(request: Request, body: unknown): { request: Request; body: unknown } {
  const messages: unknown[] = Array.isArray(body) ? body : [body]
  const normalized = messages.map(objectArguments)
  if (normalized.every((message, index) => message === messages[index])) return { request, body }
  const next = Array.isArray(body) ? normalized : normalized[0]
  return {
    request: new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: JSON.stringify(next),
      signal: request.signal,
    }),
    body: next,
  }
}

/** The id and tool name of `body` when it is a single tool call. */
const toolCallOf = (body: unknown) => {
  const parsed = toolCall.safeParse(body)
  return parsed.success ? { id: parsed.data.id, name: parsed.data.params.name } : undefined
}

/**
 * The answer to a call of a tool `toolsets` does not offer: an error result naming what to call
 * instead and telling the client to reload its tool list, rather than a bare "not found". Clients
 * keep the tool list they read when they connected, so after a release they may call tools that
 * were renamed or merged.
 */
const PACKAGE_SCOPE_TOOLS = new Set([
  'packages',
  'package_search',
  'package_inspect',
  'package_changes',
  'find_packages',
  'evaluate_dependency',
  'list_packages',
  'search_symbols',
  'repo_packages',
  'get_package_api',
  'get_symbol',
  'list_versions',
  'library_versions',
  'diff_versions',
  'library_changes',
  'upgrade_impact',
  'find_usages',
  'who_uses',
  'search_library_docs',
  'read_library_doc',
  'search_library_issues',
  'library_source',
])

const toolScopeOf = (name: string): McpToolScope | undefined => {
  if (PACKAGE_SCOPE_TOOLS.has(name) || name.startsWith('package_')) return 'packages'
  if (name === 'code_review' || name === 'reviews' || name === 'review_status') return 'reviews'
  if (name === 'commits' || name === 'check_commit_message' || name === 'commit_conventions') {
    return 'commits'
  }
  if (name === 'releases' || name.startsWith('release_')) return 'releases'
  if (name === 'jira' || name.startsWith('jira_') || name.startsWith('qa_')) return 'jira'
  if (name === 'confluence' || name.startsWith('confluence_')) return 'confluence'
  if (name === 'figma' || name.startsWith('figma_')) return 'figma'
  if (name === 'ask') return 'ask'
  return undefined
}

function unknownToolResponse(
  call: { id: string | number; name: string },
  toolsets: readonly RegistryToolset[],
  disabledScopes?: ReadonlySet<McpToolScope>,
): Response {
  const scope = toolScopeOf(call.name)
  if (scope && disabledScopes?.has(scope)) {
    return Response.json({
      jsonrpc: '2.0',
      id: call.id,
      result: {
        content: [
          {
            type: 'text',
            text: `${call.name} is disabled for this MCP token (the "${scope}" tool scope is turned off in Holtkeeper Account › Connect agents). Enable "${scope}" on the token or use another tool, and reconnect your MCP client to refresh tools/list.`,
          },
        ],
        isError: true,
      },
    })
  }
  const instead = RETIRED_TOOLS[call.name]
  const removed = REMOVED_TOOLS[call.name]
  const names = toolsets.flatMap((toolset) => toolset.tools.map((tool) => tool.name))
  const message = [
    `${call.name} is not a tool of this server${instead || removed ? ' any more' : ''}.`,
    removed ?? (instead ? `Call ${instead} instead.` : `Its tools are: ${names.join(', ')}.`),
    'Your client still has an old tool list: reconnect the Holtkeeper MCP server (in Claude Code, /mcp) to load the current one.',
  ].join(' ')
  return Response.json({
    jsonrpc: '2.0',
    id: call.id,
    result: { content: [{ type: 'text', text: message }], isError: true },
  })
}

const PARAM_ALIASES: Readonly<Record<string, readonly string[]>> = {
  issuekey: ['key'],
  ticket: ['key'],
  ticketkey: ['key'],
  issueid: ['key'],
  issue: ['key'],
  figmaurl: ['url'],
  pageurl: ['url'],
  confluenceurl: ['url'],
  link: ['url'],
  filekey: ['fileKey'],
  nodeid: ['nodeId'],
  pageid: ['pageId'],
  attachmentid: ['attachmentId'],
  repopath: ['repo'],
  repository: ['repo'],
  projectpath: ['repo'],
  mr: ['mergeRequest'],
  mriid: ['mergeRequest'],
  iid: ['mergeRequest'],
  search: ['query'],
  q: ['query'],
  text: ['query'],
}

const normalizeParamKey = (value: string) => value.replace(/[_-]+/g, '').toLowerCase()

function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  const prev = Array.from({ length: n + 1 }, (_, i) => i)
  const curr = Array.from({ length: n + 1 }, () => 0)
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min((prev[j] ?? n) + 1, (curr[j - 1] ?? n) + 1, (prev[j - 1] ?? n) + cost)
    }
    for (let j = 0; j <= n; j += 1) prev[j] = curr[j] ?? n
  }
  return prev[n] ?? n
}

function suggestParam(badKey: string, allowed: readonly string[]): string | undefined {
  const normalized = normalizeParamKey(badKey)
  const aliases = PARAM_ALIASES[normalized]
  if (aliases) {
    const matched = aliases.find((a) => allowed.includes(a))
    if (matched) return matched
  }
  const exactNorm = allowed.find((c) => normalizeParamKey(c) === normalized)
  if (exactNorm) return exactNorm
  const contains = allowed.find((c) => {
    const cn = normalizeParamKey(c)
    return (
      cn.length >= 3 &&
      normalized.length >= 3 &&
      (normalized.includes(cn) || cn.includes(normalized))
    )
  })
  if (contains) return contains
  let best: { key: string; dist: number } | undefined
  for (const candidate of allowed) {
    const dist = levenshtein(normalized, normalizeParamKey(candidate))
    const maxDist = Math.max(normalized.length, candidate.length) >= 6 ? 3 : 2
    if (dist <= maxDist && (!best || dist < best.dist)) {
      best = { key: candidate, dist }
    }
  }
  return best?.key
}

function validateToolArguments(
  body: unknown,
  toolsets: readonly RegistryToolset[],
  caller: McpCaller,
): Response | undefined {
  const messages: unknown[] = Array.isArray(body) ? body : [body]
  const toolByName = new Map(
    toolsets.flatMap((toolset) => toolset.tools.map((tool) => [tool.name, tool] as const)),
  )
  const errors: Array<{
    jsonrpc: '2.0'
    id: string | number
    result: { content: Array<{ type: 'text'; text: string }>; isError: true }
  }> = []

  for (const message of messages) {
    if (!isPlainObject(message) || message.method !== 'tools/call') continue
    const id = message.id
    if (typeof id !== 'string' && typeof id !== 'number') continue
    const params = message.params
    if (!isPlainObject(params) || typeof params.name !== 'string') continue
    const tool = toolByName.get(params.name)
    if (!tool || !isPlainObject(params.arguments)) continue
    const allowed = Object.keys(tool.input.shape)
    const allowedSet = new Set(allowed)
    const unknown = Object.keys(params.arguments).filter((key) => !allowedSet.has(key))
    if (unknown.length === 0) continue

    const parts = unknown.map((badKey) => {
      const suggestion = suggestParam(badKey, allowed)
      return suggestion
        ? `Unknown parameter "${badKey}" for ${tool.name}; did you mean "${suggestion}"?`
        : `Unknown parameter "${badKey}" for ${tool.name}.`
    })
    const textMessage = `${parts.join(' ')} Valid parameters: ${allowed.join(', ')}.`
    if (!caller.unrecorded?.has(tool.name)) {
      caller.usage.record({
        at: caller.now().toISOString(),
        tool: tool.name,
        principal: caller.principal.id,
        name: caller.principal.name,
        ...(caller.client ? { client: caller.client } : {}),
        ...(caller.token ? { token: caller.token } : {}),
        ok: false,
        durationMs: 0,
      })
    }
    errors.push({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: textMessage }], isError: true },
    })
  }

  if (errors.length === 0) return undefined
  return Response.json(Array.isArray(body) ? errors : errors[0])
}

/**
 * Answers one request (Streamable HTTP, stateless) with a fresh server over `toolsets`.
 * Responses are JSON, except calls of `STREAMED_TOOLS`, which are answered as an event stream so
 * progress reaches the client while the tool runs, with a keep-alive comment every few seconds.
 * A request the client aborts closes the server, which aborts the signal of its running tools. A
 * call of a tool `toolsets` does not offer is answered with what to call instead and a hint to
 * reload the tool list (`RETIRED_TOOLS`, `REMOVED_TOOLS`). Unknown parameters on `tools/call`
 * are rejected with suggestions before Zod strips them.
 */
export async function serveToolsets(
  incoming: Request,
  toolsets: readonly RegistryToolset[],
  caller: McpCaller,
  disabledScopes?: ReadonlySet<McpToolScope>,
): Promise<Response> {
  const raw: unknown = await incoming
    .clone()
    .json()
    .catch(() => undefined)
  const { request, body } = withObjectArguments(incoming, raw)
  const call = toolCallOf(body)
  if (call && !toolsets.some((toolset) => toolset.tools.some((tool) => tool.name === call.name)))
    return unknownToolResponse(call, toolsets, disabledScopes)
  const invalidArgs = validateToolArguments(body, toolsets, caller)
  if (invalidArgs) return invalidArgs
  const stream =
    call !== undefined &&
    STREAMED_TOOLS.has(call.name) &&
    (request.headers.get('accept')?.includes('text/event-stream') ?? false)
  const server = registryServer(toolsets, caller)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: !stream,
    // Keeps bytes flowing while a slow tool runs, under the idle timeouts of the HTTP server and
    // of proxies in front of it.
    ...(stream && { keepAliveMs: STREAM_KEEP_ALIVE_MS }),
  })
  await server.connect(transport)
  // A client that goes away (cancel, dropped connection) aborts the tool it was waiting for.
  if (request.signal.aborted) {
    void server.close()
    return new Response(null, { status: 499 })
  }
  request.signal.addEventListener('abort', () => void server.close(), { once: true })
  try {
    return await transport.handleRequest(request)
  } finally {
    // A streamed response is still being written; its transport ends with the stream.
    if (!stream) void server.close()
  }
}

/**
 * Answers one request to the MCP endpoint with the registry's MCP toolsets, limited to the
 * repositories the caller may read (`serveToolsets`). Every tool call is counted in `usage`.
 */
export const handleMcpRequest = (request: Request, context: McpRequestContext): Promise<Response> =>
  serveToolsets(request, mcpToolsets(context), context, context.disabledScopes)
