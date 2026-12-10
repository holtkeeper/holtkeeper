import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Agent } from '@holtkeeper/agent'
import { z } from 'zod'

import type { ReleaseEntry } from './types.ts'

/** Section headings of a summary, in the prose language; English ones fill any gap. */
export const headingsSchema = z
  .object({
    highlights: z.string().optional(),
    codeChanges: z.string().optional(),
    dependencies: z.string().optional(),
    check: z.string().optional(),
  })
  .optional()
  .describe(
    'Short headings in the prose language for the sections: highlights ("Highlights"), codeChanges ("Code changes"), dependencies ("Dependencies"), check ("What to check")',
  )

const defaultHeadings = {
  highlights: 'Highlights',
  codeChanges: 'Code changes',
  dependencies: 'Dependencies',
  check: 'What to check',
} as const

/** The heading of one summary section: the agent's translation, else the English default. */
export const headingOf = (
  headings: z.infer<typeof headingsSchema>,
  key: keyof typeof defaultHeadings,
): string => headings?.[key]?.trim() || defaultHeadings[key]

/** Task kind of release summaries, for model routing in `llm.models`. */
export const releaseSummaryTaskKind = 'release-notes'

/** The prompt line that asks for prose in `language` and leaves code and names unchanged. */
export const proseLanguageRule = (language: string) =>
  `Write the prose in ${language}. Keep code, identifiers, versions, package names, file paths and established technical terms unchanged.`

const announcementSchema = z.object({
  packages: z
    .array(
      z.object({
        name: z.string().describe('Package or repository name exactly as given'),
        overview: z.string().describe('One or two sentences about what this version changes'),
        highlights: z.array(z.string()).describe('The most important changes, one sentence each'),
        breaking: z
          .array(
            z.object({
              change: z.string().describe('What breaks, one sentence'),
              migration: z.string().optional().describe('How to migrate, one or two sentences'),
            }),
          )
          .describe('Breaking changes with migration hints; empty when nothing breaks'),
      }),
    )
    .describe('One item per package, in the order given'),
})

/** What `writeAnnouncementNotes` writes for each package of a release announcement. */
export type AnnouncementNotes = z.infer<typeof announcementSchema>['packages']

/** One package (or repository) version of an announcement, as `writeAnnouncementNotes` reads it. */
export interface AnnouncementNotesPackage {
  name: string
  version: string
  previous?: string
  entries: readonly ReleaseEntry[]
  /** Breaking changes of the public API between `previous` and `version`. */
  apiBreaking?: readonly { name: string; change: string; before?: string; after?: string }[]
}

/**
 * Notes for a release announcement covering one or more package versions, in one cheap call (task
 * kind `release-notes`, tier `fast`): per package an overview, highlights and the breaking
 * changes with migration hints, taken from breaking commits and the public API diff. Prose is in
 * `language` (English by default), code and technical terms stay English; the Guide's `releases`
 * section reaches the agent as for `writeSummary`. Rejects when the agent fails or a budget
 * refuses the call, so callers announce without notes.
 */
export async function writeAnnouncementNotes(
  agent: Agent,
  input: {
    packages: readonly AnnouncementNotesPackage[]
    language?: string
    signal?: AbortSignal
  },
): Promise<AnnouncementNotes> {
  const packages = input.packages.map((pkg) => ({
    name: pkg.name,
    version: pkg.version,
    ...(pkg.previous ? { previous: pkg.previous } : {}),
    changes: pkg.entries
      .filter((entry) => entry.included)
      .slice(0, 80)
      .map((entry) => ({
        type: entry.type ?? 'other',
        ...(entry.scope ? { scope: entry.scope } : {}),
        ...(entry.breaking ? { breaking: true } : {}),
        text: entry.text,
        commits: entry.commits.slice(0, 2).map((commit) => commit.subject),
      })),
    ...(pkg.apiBreaking?.length
      ? {
          apiBreaking: pkg.apiBreaking.slice(0, 30).map((change) => ({
            ...change,
            ...(change.before ? { before: change.before.slice(0, 600) } : {}),
            ...(change.after ? { after: change.after.slice(0, 600) } : {}),
          })),
        }
      : {}),
  }))
  const language = input.language ?? 'English'
  const scratch = await mkdtemp(join(tmpdir(), 'holtkeeper-release-'))
  try {
    const result = await agent.run({
      dir: scratch,
      system: [
        'You announce new versions to the developers who depend on them: what changed, what breaks and how to migrate.',
        'Follow the repository rules in the context for audience and style; they win over these defaults.',
        `Write the prose in ${language}. Keep code, identifiers, package names, file paths and established technical terms in English.`,
        'Keep every item to one sentence, no commit hashes. Base everything on the changes given: a breaking change comes from a breaking commit or an apiBreaking entry (removed exports, members removed from a declaration).',
      ].join('\n'),
      prompt: [
        'Write the announcement notes of these package versions.',
        'Packages as JSON:',
        JSON.stringify(packages, null, 2),
      ].join('\n\n'),
      capabilities: [],
      output: announcementSchema,
      maxTurns: 3,
      taskKind: releaseSummaryTaskKind,
      tier: 'fast',
      ...(input.signal ? { signal: input.signal } : {}),
    })
    const answer = result.output
    if (!answer) throw new Error('the agent returned no structured answer')
    return answer.packages
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
