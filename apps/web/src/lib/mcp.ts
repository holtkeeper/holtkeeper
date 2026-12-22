import type { McpToolScope } from '@holtkeeper/api'

/** Ways to add the MCP endpoint to clients; `secret` defaults to a placeholder. */
export function mcpSetup(endpoint: string, secret = '<token>') {
  const header = `Authorization: Bearer ${secret}`
  return {
    claudeCode: `claude mcp add --transport http holtkeeper ${endpoint} --header "${header}"`,
    json: JSON.stringify(
      {
        mcpServers: {
          holtkeeper: {
            type: 'http',
            url: endpoint,
            headers: { Authorization: `Bearer ${secret}` },
          },
        },
      },
      null,
      2,
    ),
    cursor: JSON.stringify(
      {
        mcpServers: {
          holtkeeper: { url: endpoint, headers: { Authorization: `Bearer ${secret}` } },
        },
      },
      null,
      2,
    ),
    curl: `curl -s ${endpoint} -H "${header}" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
  }
}

export const mcpToolScopeOptions: readonly {
  id: McpToolScope
  label: string
  tools: string
  description: string
}[] = [
  {
    id: 'packages',
    label: 'Packages',
    tools: 'package_search, package_inspect, package_changes',
    description: 'APIs, docs, source, versions and usages of fleet and third-party libraries.',
  },
  {
    id: 'jira',
    label: 'Jira & QA',
    tools: 'jira_read, jira_write',
    description: 'Jira issues, search, QA changes and updates with your personal token.',
  },
  {
    id: 'confluence',
    label: 'Confluence',
    tools: 'confluence_read, confluence_write',
    description: 'Spaces, search, reading and editing Confluence pages.',
  },
  {
    id: 'figma',
    label: 'Figma',
    tools: 'figma_find, figma_inspect, figma_export',
    description: 'File search, CSS/token inspection and optimized asset exports.',
  },
  {
    id: 'reviews',
    label: 'Reviews',
    tools: 'code_review',
    description: 'Merge request review status, threads and review triggers.',
  },
  {
    id: 'commits',
    label: 'Commits',
    tools: 'commits',
    description: 'Repository commit conventions and checks.',
  },
  {
    id: 'releases',
    label: 'Releases',
    tools: 'releases',
    description: 'Release rules, statuses and changelog inspection.',
  },
  {
    id: 'ask',
    label: 'Ask AI',
    tools: 'ask',
    description: 'Agent answers over Holtkeeper data using the AI budget.',
  },
]

/** A client the setup block has a tab for. */
export type McpClient = 'claude-code' | 'cursor' | 'json' | 'curl'

/** The setup block's client tabs in order, each naming the `mcpSetup` field it shows. */
export const mcpClients: readonly {
  id: McpClient
  label: string
  field: keyof ReturnType<typeof mcpSetup>
}[] = [
  { id: 'claude-code', label: 'Claude Code', field: 'claudeCode' },
  { id: 'cursor', label: 'Cursor', field: 'cursor' },
  { id: 'json', label: '.mcp.json', field: 'json' },
  { id: 'curl', label: 'curl check', field: 'curl' },
]

/** Expiry choices of a new token, in days; `0` never expires. */
export const tokenLifetimes = [
  { id: '30', label: '30 days' },
  { id: '90', label: '90 days' },
  { id: '365', label: '1 year' },
  { id: '0', label: 'Never' },
] as const

/** The MCP tools agents use to read indexed library docs, changes and source. */
export const libraryTools = ['package_search', 'package_inspect', 'package_changes'] as const

interface JsonSchema {
  type?: string | string[]
  description?: string
  enum?: unknown[]
  items?: JsonSchema
  anyOf?: JsonSchema[]
  minimum?: number
  maximum?: number
}

/** A tool as the MCP endpoint lists it (`tools/list`). */
export interface McpTool {
  name: string
  description?: string
  inputSchema: { properties?: Record<string, JsonSchema>; required?: string[] }
  _meta?: {
    ui?: {
      resourceUri?: string
      visibility?: readonly ('model' | 'app')[]
    }
  }
}

export const isModelVisibleTool = (tool: McpTool): boolean => {
  // oxlint-disable-next-line no-underscore-dangle -- MCP protocol field name
  const vis = tool._meta?.ui?.visibility
  return !vis || vis.includes('model')
}

/** One argument of a tool, ready to show. */
export interface McpToolParam {
  name: string
  type: string
  required: boolean
  description?: string
}

const typeOf = (schema: JsonSchema): string => {
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(' | ')
  if (schema.anyOf) return schema.anyOf.map(typeOf).join(' | ')
  const base = Array.isArray(schema.type) ? schema.type.join(' | ') : (schema.type ?? 'any')
  if (base === 'array') return `${schema.items ? typeOf(schema.items) : 'any'}[]`
  if (schema.minimum !== undefined && schema.maximum !== undefined)
    return `${base} ${schema.minimum}–${schema.maximum}`
  return base
}

/** The arguments of `tool`, required ones first, otherwise in schema order. */
export const toolParams = (tool: McpTool): McpToolParam[] => {
  const required = new Set(tool.inputSchema.required ?? [])
  return Object.entries(tool.inputSchema.properties ?? {})
    .map(([name, schema]) => {
      const param: McpToolParam = { name, type: typeOf(schema), required: required.has(name) }
      if (schema.description) param.description = schema.description
      return param
    })
    .toSorted((a, b) => Number(b.required) - Number(a.required))
}

const packageTools = new Set([
  'package_search',
  'package_inspect',
  'package_changes',
  'find_packages',
  'package_location',
  'package_api',
  'package_usage',
  'package_docs',
  'package_source',
  'evaluate_dependency',
])
type ToolGroup = 'packages' | 'repository' | 'jira' | 'confluence' | 'figma' | 'ask'

const groupOf = (name: string): ToolGroup => {
  if (name === 'packages' || packageTools.has(name)) return 'packages'
  if (name === 'ask') return 'ask'
  if (name === 'jira' || name.startsWith('jira_') || name.startsWith('qa_')) return 'jira'
  if (name === 'confluence' || name.startsWith('confluence_')) return 'confluence'
  if (name === 'figma' || name.startsWith('figma_')) return 'figma'
  return 'repository'
}

export const groupTools = (tools: readonly McpTool[]) =>
  (
    [
      {
        id: 'packages',
        label: 'Packages',
        description:
          'API, docs, source, versions, changes and usages of your own packages and third-party libraries.',
      },
      {
        id: 'repository',
        label: 'Repository',
        description:
          'Commit conventions, merge request code reviews, releases and secret exposure reporting.',
      },
      {
        id: 'jira',
        label: 'Jira & QA',
        description:
          'Assigned tasks, issue details, Git/MR changes, QA notes, Confluence & Figma previews, inline attachments and mutations with your personal Atlassian token.',
      },
      {
        id: 'confluence',
        label: 'Confluence',
        description:
          'Space browsing, CQL/full-text search, page reading (including tiny links), section-safe editing, comments and attachments using your personal Atlassian token.',
      },
      {
        id: 'figma',
        label: 'Figma',
        description:
          'Read-only file search, Auto Layout CSS inspection, tokens, comments, SVGO-optimized SVG, PNG/WebP/AVIF and original image fill exports.',
      },
      {
        id: 'ask',
        label: 'Ask',
        description:
          'One question answered by an agent over the other tools, every statement with its source. Offered while the mcp.ask setting is on; spends the AI budget.',
      },
    ] as const
  )
    .map((group) =>
      Object.assign(
        {
          tools: tools.filter(
            (tool) => isModelVisibleTool(tool) && groupOf(tool.name) === group.id,
          ),
        },
        group,
      ),
    )
    .filter((group) => group.tools.length)
