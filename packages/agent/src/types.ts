import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'
import type { z } from 'zod'

import type { ModelTier, ReasoningEffort } from './tiers.ts'
import type { AgentRuntime, TranscriptSink } from './transcript.ts'

/** What the agent may do in the checkout. */
export type AgentCapability = 'read' | 'search'

/** Image passed to a one-shot agent run for multimodal inspection or OCR. */
export interface AgentImageInput {
  bytes: Uint8Array
  mediaType: string
}

export interface AgentTask<Output = unknown> {
  /** Checkout the agent works in; it must not touch anything outside. */
  dir: string
  prompt: string
  /** Optional images attached to the initial user message (for one-shot vision calls). */
  images?: readonly AgentImageInput[]
  system?: string
  /** Default `['read', 'search']`. */
  capabilities?: AgentCapability[]
  /** When given, the agent must answer with JSON matching it; the result carries it parsed. */
  output?: z.ZodType<Output>
  maxTurns?: number
  /**
   * Spend cap of the run in USD. Once the run's cost reaches it, the agent stops and fails with
   * `BudgetExceededError` carrying what the run used. Adapters that cannot price a run ignore it.
   */
  maxCostUsd?: number
  /**
   * Soft spend limit in USD: once the run's cost reaches it, the agent stops calling tools and is
   * asked for its final answer, as at the turn limit, instead of failing. Adapters that cannot
   * price a run or continue it ignore it.
   */
  answerAtCostUsd?: number
  /**
   * Keeps earlier tool results from filling the context: once the results still in the
   * conversation exceed `maxChars` characters, every one but the newest `keepLast` that is longer
   * than a short note is replaced by a note saying it was cleared (the call and its arguments
   * stay, so the agent can repeat it). A cleared result stays cleared. Adapters that do not keep
   * the conversation themselves ignore it.
   */
  trimToolResults?: { maxChars: number; keepLast: number }
  /** Lines `read_file` returns without an explicit `limit`, below the adapter's default. */
  readLines?: number
  /**
   * Expected cost of the run in USD, for the budget check before it starts. Default: the mean cost
   * of this week's runs of the task kind. Adapters ignore it.
   */
  estimateUsd?: number
  signal?: AbortSignal
  /**
   * A follow-up for a shallow answer: when the agent gives its final answer without having called
   * any tool, the run continues once with this text as the next user message and returns the
   * answer to it (the first answer stays the result when the second gives none). Skipped at the
   * turn limit or cost cap. Adapters that cannot continue a run ignore it.
   */
  followUpWithoutTools?: string
  /**
   * Model tier the task runs on (`fast`, `main`, `deep`), with the tier's reasoning effort.
   * Default `DEFAULT_TIER` (`main`). Callers never name a model.
   */
  tier?: ModelTier
  /** Reasoning effort instead of the tier's, on providers that support effort. */
  effort?: ReasoningEffort
  /**
   * What kind of work this is (`review`, `refactor`, `triage`, ...), for knowledge, instructions
   * and reporting. It never changes the model or what the agent may do.
   */
  taskKind?: string
  /**
   * Step of the work within `taskKind` (a review's `initial`, `reply`, ...), for reporting only;
   * it changes nothing about the run.
   */
  phase?: string
  /**
   * A pre-selected knowledge and conventions block. Adapters place it early in the system prompt,
   * before anything run-specific, so repeated runs share a cacheable prefix.
   */
  context?: string
  /**
   * Stands in for files the checkout lacks: a read of such a file returns `externalFiles.read`,
   * a search under such a path that finds nothing its `hint`. Adapters with their own file tools
   * refuse the call with the `hint` instead.
   */
  externalFiles?: ExternalFiles
  /** In-process tools mounted for this task; their tools are allowed in addition to `capabilities`. */
  toolsets?: readonly Toolset[]
  /** External MCP servers by name. Every tool of a listed server is allowed; no other server is loaded. */
  mcpServers?: Record<string, McpServerConfig>
  /**
   * Receives the run's events: its start, every model message and tool call, tool results and
   * the outcome with usage and cost. Adapters never write their options, environment or secrets.
   */
  transcript?: TranscriptSink
}

/** Token counts of one run, summed over every model the run used. */
export interface AgentUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export interface AgentResult<Output = unknown> {
  /** Final answer text. */
  text: string
  output?: Output
  /**
   * Model requests the run made. An adapter that asks for a final answer after its turn limit
   * counts that request too, so this can exceed the limit by one.
   */
  turns: number
  costUsd?: number
  usage?: AgentUsage
  /** The provider's id of the model the run used, when the adapter knows it. */
  model?: string
  /** Who served the run (e.g. the credential name), when an agent routes between providers. */
  provider?: string
  /**
   * Prompt tokens of the run's first model request (system prompt, task prompt and tool schemas,
   * cached or not): the fixed part every later request repeats. Set when the adapter knows it.
   */
  startTokens?: number
  /** The loop that ran the task. */
  runtime?: AgentRuntime
  /** Where the run's transcript was stored (an artifact id), when the caller stored one. */
  transcriptRef?: string
  /** Calls per mounted tool name, when the host counted them; tools never called are left out. */
  toolCalls?: Record<string, number>
}

/**
 * Answers for paths a checkout does not hold but something else knows, such as dependencies
 * that are not installed. The file tools of an adapter ask it instead of failing.
 */
export interface ExternalFiles {
  /**
   * Text that stands in for the file at `path` (as the agent wrote it), with what it comes from
   * said in its first line; `undefined` when the path is not one it answers for. Adapters call
   * it only for files the checkout lacks.
   */
  read(path: string, lines?: { offset?: number; limit?: number }): Promise<string | undefined>
  /**
   * What to call instead of reading or searching `path` (a file path or a glob), for searches
   * and for adapters whose file tools cannot return other content; `undefined` when the path is
   * not one it answers for.
   */
  hint(path: string): string | undefined
}

/** What a tool may use while it runs: the checkout it is confined to and the task's abort signal. */
export interface ToolContext {
  /** Absolute checkout directory; tools must not read or write outside it. */
  dir: string
  signal: AbortSignal
  /** Tells whoever waits for a long call what it is doing now; absent when nobody listens. */
  progress?: (message: string) => void
}

/**
 * A tool the agent can call. `run` returns compact text meant for the model: it stays within the
 * tool's output budget and marks truncation instead of dumping whole files. Throwing reports an
 * error to the model; it does not fail the task.
 */
export interface AgentTool<Input extends z.ZodObject = z.ZodObject> {
  /** Dotted name, unique across mounted toolsets, e.g. `code.search`. */
  name: string
  description: string
  /** Arguments schema; the model sees it as the tool's JSON schema. */
  input: Input
  run(input: z.infer<Input>, ctx: ToolContext): Promise<string> | string
}

/**
 * A named group of tools that is mounted together, e.g. `code` or `docs`. `instructions`, a
 * sentence or two on when to use its tools, reaches the model in the system prompt.
 */
export interface Toolset {
  name: string
  tools: AgentTool[]
  instructions?: string
}

/**
 * An LLM agent that works on a repository checkout: code review, refactoring for breaking
 * changes, writing tests. Callers depend on this interface only; the provider is configuration.
 */
export interface Agent {
  readonly name: string
  run<Output>(task: AgentTask<Output>): Promise<AgentResult<Output>>
}
