import type { AgentTool, ToolContext, Toolset } from '@holtkeeper/agent'
import type { z } from 'zod'

/** Extra non-text content blocks a tool may return over MCP (e.g. screenshot attachments). */
export type McpExtraContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | {
      type: 'resource'
      resource:
        | { uri: string; mimeType?: string; text: string }
        | { uri: string; mimeType?: string; blob: string }
    }

/** Rich MCP tool answer carrying text for the model plus structured JSON for an MCP App view. */
export interface McpToolResult {
  text: string
  structuredContent?: Record<string, unknown>
  extraContent?: readonly McpExtraContent[]
}

/** MCP Apps (`io.modelcontextprotocol/ui`) metadata attached to a tool in `tools/list`. */
export interface McpToolUiMeta {
  resourceUri?: string
  visibility?: readonly ('model' | 'app')[]
}

/** Static `ui://` or reference resource registered on the MCP server alongside a toolset. */
export interface McpResource {
  name: string
  title?: string
  description?: string
  uri: string
  mimeType: string
  meta?: Record<string, unknown>
  read(): Promise<string> | string
}

/**
 * A tool of the registry: an `AgentTool` that internal agents mount in-process and the server's
 * MCP endpoint exposes under the same name and input schema.
 */
export interface RegistryTool<Input extends z.ZodObject = z.ZodObject> extends AgentTool<Input> {
  /** `false` for tools that write (e.g. propose an entry); MCP clients see it as `readOnlyHint`. Default `true`. */
  readOnly?: boolean
  /** What a call is about (a package, a repository), for usage statistics. */
  subject?(input: z.infer<Input>): string | undefined
  /** Hits returned when `limit` is not passed; result caps clamp it like an explicit `limit`. */
  defaultLimit?: number
  /**
   * How to ask this tool for less, said when a result is cut for length, e.g. "pass `include`
   * with fewer parts". Default: a generic "narrow the request".
   */
  narrow?: string
  /** Optional MCP Apps UI binding and visibility (`_meta.ui`). */
  ui?: McpToolUiMeta
  /** Optional rich MCP handler returning `structuredContent` or image/resource blocks alongside `text`. */
  runMcp?(input: z.infer<Input>, ctx: ToolContext): Promise<McpToolResult> | McpToolResult
}

/** A toolset of the registry; MCP clients get its `instructions` as server instructions. */
export interface RegistryToolset extends Toolset {
  tools: RegistryTool[]
  resources?: readonly McpResource[]
}

/** A tool failure whose message is meant for the agent as it is. */
export class ToolError extends Error {}

/** Declares a tool with its input type inferred from the schema. */
export function defineTool<Input extends z.ZodObject>(
  tool: {
    name: string
    description: string
    input: Input
    readOnly?: boolean
    subject?: (input: z.infer<Input>) => string | undefined
    defaultLimit?: number
    narrow?: string
    ui?: McpToolUiMeta
  } & (
    | {
        run: (input: z.infer<Input>, ctx: ToolContext) => Promise<string> | string
        runMcp?: (input: z.infer<Input>, ctx: ToolContext) => Promise<McpToolResult> | McpToolResult
      }
    | {
        run?: never
        runMcp: (input: z.infer<Input>, ctx: ToolContext) => Promise<McpToolResult> | McpToolResult
      }
  ),
): RegistryTool {
  const { subject, runMcp, run: rawRun } = tool
  const run =
    rawRun ??
    (async (input: z.infer<Input>, ctx: ToolContext) => (await tool.runMcp(input, ctx)).text)
  return {
    name: tool.name,
    description: tool.description,
    input: tool.input,
    run,
    ...(runMcp ? { runMcp: (input: z.infer<Input>, ctx: ToolContext) => runMcp(input, ctx) } : {}),
    ...(tool.readOnly !== undefined ? { readOnly: tool.readOnly } : {}),
    ...(subject ? { subject: (input: z.infer<Input>) => subject(input) } : {}),
    ...(tool.defaultLimit !== undefined ? { defaultLimit: tool.defaultLimit } : {}),
    ...(tool.narrow !== undefined ? { narrow: tool.narrow } : {}),
    ...(tool.ui ? { ui: tool.ui } : {}),
  }
}
