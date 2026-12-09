import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'

import { z } from 'zod'

import { resolveInside } from './paths.ts'
import type { AgentCapability, AgentTool, ExternalFiles, ToolContext } from './types.ts'

/** Limits of the built-in file tools of adapters that run their own tool loop. */
export interface LocalToolLimits {
  /** Characters a single tool result may return; longer output is cut and marked. */
  maxOutputChars: number
  /** Lines `read_file` returns without an explicit `limit`. */
  maxReadLines: number
  /** Entries `glob` and `grep` list at most. */
  maxEntries: number
}

export const DEFAULT_LOCAL_TOOL_LIMITS: LocalToolLimits = {
  maxOutputChars: 30_000,
  maxReadLines: 2000,
  maxEntries: 200,
}

function tool<Input extends z.ZodObject>(definition: {
  name: string
  description: string
  input: Input
  run(input: z.infer<Input>, ctx: ToolContext): Promise<string> | string
}): AgentTool {
  return definition
}

const SKIPPED = /(^|\/)(node_modules|\.git|dist|build|coverage|vendor|\.next|\.turbo|\.cache)(\/|$)/
const MAX_GREP_BYTES = 1_000_000

/** `text` cut to `max` characters with a marker saying how much was left out. */
export function clipOutput(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n… [truncated ${text.length - max} characters]`
}

/**
 * Whether a file tool failed because the checkout does not hold the path: it does not exist, or
 * it lies outside the working directory (where uninstalled dependencies are looked for too).
 */
function lacks(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : ''
  return (
    code === 'ENOENT' ||
    code === 'ENOTDIR' ||
    (error instanceof Error && error.message.endsWith('is outside the working directory'))
  )
}

function relativeTo(dir: string, path: string): string {
  return relative(dir, path).split(sep).join('/')
}

function checkPattern(pattern: string): void {
  if (isAbsolute(pattern) || pattern.split('/').includes('..'))
    throw new Error(`${pattern} is outside the working directory`)
}

async function files(dir: string, root: string, pattern: string, signal: AbortSignal) {
  checkPattern(pattern)
  const found: string[] = []
  for await (const file of new Bun.Glob(pattern).scan({ cwd: root, onlyFiles: true })) {
    signal.throwIfAborted()
    const rel = relativeTo(dir, resolveInside(root, file))
    if (!SKIPPED.test(rel)) found.push(rel)
  }
  return found.toSorted()
}

/**
 * The tools a capability grants in adapters with their own tool loop, confined to the task
 * directory: `read` → `read_file`, `glob`; `search` → `grep`.
 * Paths outside the directory (symlinks resolved) are refused with an error result. With
 * `external`, a `read_file` whose file the checkout lacks (missing, or outside the directory)
 * answers with `external.read` when that has something, and a `glob` or `grep` that finds nothing
 * or is pointed at a missing folder with `external.hint`.
 */
export function localTools(
  capabilities: readonly AgentCapability[],
  options: {
    limits?: Partial<LocalToolLimits>
    external?: ExternalFiles
  } = {},
): AgentTool[] {
  const limits = { ...DEFAULT_LOCAL_TOOL_LIMITS, ...options.limits }
  const granted = new Set(capabilities)
  const tools: AgentTool[] = []
  const clip = (text: string) => clipOutput(text, limits.maxOutputChars)
  const { external } = options

  if (granted.has('read')) {
    tools.push(
      tool({
        name: 'read_file',
        description:
          'Read a text file in the repository. Returns numbered lines. Use offset/limit (1-based line numbers) for large files.',
        input: z.object({
          path: z.string().min(1).describe('Path relative to the repository root'),
          offset: z.number().int().min(1).optional(),
          limit: z.number().int().min(1).optional(),
        }),
        async run({ path, offset = 1, limit = limits.maxReadLines }, { dir }) {
          let text: string
          try {
            text = await readFile(resolveInside(dir, path), 'utf8')
          } catch (error) {
            const stand = lacks(error) ? await external?.read(path, { offset, limit }) : undefined
            if (stand === undefined) throw error
            return clip(stand)
          }
          const lines = text.split(/\r?\n/)
          const slice = lines.slice(offset - 1, offset - 1 + limit)
          const body = slice.map((line, index) => `${offset + index}\t${line}`).join('\n')
          const rest = lines.length - (offset - 1 + slice.length)
          return clip(rest > 0 ? `${body}\n… ${rest} more lines` : body)
        },
      }),
      tool({
        name: 'glob',
        description:
          'List repository files matching a glob pattern such as "src/**/*.ts". Dependencies and build output are skipped.',
        input: z.object({
          pattern: z.string().min(1),
          path: z.string().optional().describe('Directory to search from; default the root'),
        }),
        async run({ pattern, path = '.' }, { dir, signal }) {
          const found = await files(dir, resolveInside(dir, path), pattern, signal).catch(
            (error: unknown) => {
              const hint = lacks(error) ? external?.hint(path) : undefined
              if (hint === undefined) throw error
              return hint
            },
          )
          if (typeof found === 'string') return found
          if (!found.length)
            return external?.hint(path === '.' ? pattern : `${path}/${pattern}`) ?? 'no files found'
          const shown = found.slice(0, limits.maxEntries)
          const more = found.length - shown.length
          return clip([...shown, ...(more > 0 ? [`… ${more} more files`] : [])].join('\n'))
        },
      }),
    )
  }

  if (granted.has('search')) {
    tools.push(
      tool({
        name: 'grep',
        description:
          'Search file contents with a regular expression. Returns "path:line: text" for each match. Files over 1 MB are not searched and are named in the result.',
        input: z.object({
          pattern: z.string().min(1).describe('JavaScript regular expression'),
          glob: z.string().optional().describe('Files to search, default "**/*"'),
          path: z.string().optional().describe('Directory or file to search; default the root'),
          ignoreCase: z.boolean().optional(),
        }),
        async run({ pattern, glob = '**/*', path = '.', ignoreCase }, { dir, signal }) {
          const regex = new RegExp(pattern, ignoreCase ? 'i' : undefined)
          const matches: string[] = []
          const tooLarge: string[] = []
          const root = resolveInside(dir, path)
          const searched = await stat(root)
            .then((found) =>
              found.isFile() ? [relativeTo(dir, root)] : files(dir, root, glob, signal),
            )
            .catch((error: unknown) => {
              const hint = lacks(error) ? external?.hint(path) : undefined
              if (hint === undefined) throw error
              return hint
            })
          if (typeof searched === 'string') return searched
          for (const file of searched) {
            if (matches.length >= limits.maxEntries) break
            const absolute = resolveInside(dir, file)
            // oxlint-disable-next-line no-await-in-loop -- stops early once enough matches are found
            if ((await stat(absolute)).size > MAX_GREP_BYTES) {
              tooLarge.push(file)
              continue
            }
            // oxlint-disable-next-line no-await-in-loop -- see above
            const text = await readFile(absolute, 'utf8')
            if (text.slice(0, 8000).includes('\0')) continue
            for (const [index, line] of text.split(/\r?\n/).entries()) {
              if (!regex.test(line)) continue
              matches.push(`${file}:${index + 1}: ${line.slice(0, 300)}`)
              if (matches.length >= limits.maxEntries) break
            }
          }
          const skipped = tooLarge.length
            ? [
                `not searched: ${tooLarge.length} ${tooLarge.length === 1 ? 'file' : 'files'} over 1 MB (${tooLarge.slice(0, 5).join(', ')}${tooLarge.length > 5 ? ', …' : ''}); read them in parts with read_file, so no match here proves nothing about them`,
              ]
            : []
          if (!matches.length)
            return (
              external?.hint(path === '.' ? glob : `${path}/${glob}`) ??
              ['no matches', ...skipped].join('\n')
            )
          const full =
            matches.length >= limits.maxEntries ? ['… more matches; narrow the search'] : []
          return clip([...skipped, ...matches, ...full].join('\n'))
        },
      }),
    )
  }

  return tools
}
