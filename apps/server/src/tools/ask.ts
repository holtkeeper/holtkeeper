import type { ToolContext } from '@holtkeeper/agent'
import { type RegistryToolset, ToolError, defineTool } from '@holtkeeper/agent-tools'
import { z } from 'zod'

import { REPO_FORMS } from '../api-surface/repo-arg.ts'

export interface AskInput {
  question: string
  repo?: string
  files?: string[]
}

export interface AskAccess {
  ask(input: AskInput, ctx: Pick<ToolContext, 'signal' | 'progress'>): Promise<string>
}

export const ASK_TOOL = 'ask'

const ASK_HELP = [
  '## `ask` — Source-Grounded Codebase Q&A Hub',
  '',
  'Pass a specific `question` (at least 8 characters), plus optional `repo` and `files`.',
  'An agent answers read-only with your access and cites sources (`[pkg:...]`, `[file:...]`, `[doc:...]`, `[url:...]`). Takes up to a minute and counts against the daily AI limit.',
].join('\n')

export function askToolset(access: AskAccess): RegistryToolset {
  return {
    name: 'ask',
    instructions:
      'ask answers a question that would take several of these tools, with sources; it takes up to a minute and spends the AI budget, so use the direct tools for single lookups.',
    tools: [
      defineTool({
        name: ASK_TOOL,
        description:
          'Answers a specific question about organization packages, third-party libraries, repositories, and stacks with source citations (`action: "ask"` default, or `"help"`). Takes up to a minute.',
        input: z.object({
          action: z.enum(['ask', 'help']).optional().describe('Action to run (default "ask")'),
          question: z
            .string()
            .max(2000)
            .optional()
            .describe('One specific question, with the names and versions involved'),
          repo: z
            .string()
            .min(1)
            .optional()
            .describe(`The repository you work in, ${REPO_FORMS}: its versions apply`),
          files: z
            .array(z.string().min(1))
            .max(50)
            .optional()
            .describe('Repository-relative paths the question is about'),
        }),
        run: ({ action, question, repo, files }, ctx) => {
          if (action === 'help') return Promise.resolve(ASK_HELP)
          const trimmed = question?.trim() ?? ''
          if (trimmed.length < 8) {
            throw new ToolError('Pass a specific `question` (at least 8 characters).')
          }
          return access.ask(
            { question: trimmed, ...(repo && { repo }), ...(files?.length && { files }) },
            { signal: ctx.signal, ...(ctx.progress && { progress: ctx.progress }) },
          )
        },
        subject: ({ repo, question }) => repo ?? question?.slice(0, 80),
      }),
    ],
  }
}
