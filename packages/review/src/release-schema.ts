import { z } from 'zod'

/** What a release overview found; stored with the skipped review record of the release merge request. */
export const releaseOverviewSchema = z.object({
  source: z.string(),
  target: z.string(),
  version: z.string(),
  tag: z.string(),
  bump: z.enum(['major', 'minor', 'patch']),
  counts: z.object({
    features: z.number().int(),
    fixes: z.number().int(),
    internal: z.number().int(),
    breaking: z.number().int(),
  }),
  latest: z.object({ tag: z.string(), at: z.string().optional() }).optional(),
  tagUrl: z.string().optional(),
  pipeline: z.enum(['success', 'failed', 'running', 'none']),
  mergeRequests: z.array(
    z.object({
      id: z.number().int(),
      title: z.string(),
      webUrl: z.string(),
      group: z.enum(['features', 'fixes', 'internal']),
      breaking: z.boolean(),
      tickets: z.array(z.string()),
      /** Tracker links of `tickets` by key, when the tracker gave them. */
      ticketUrls: z.record(z.string(), z.string()).optional(),
      additions: z.number().int().optional(),
      deletions: z.number().int().optional(),
      reviewed: z.boolean(),
      openFindings: z.number().int(),
    }),
  ),
  commitsCapped: z.boolean(),
  criticalVulnerabilities: z.number().int().optional(),
  outside: z.object({
    dependencies: z.array(
      z.object({
        name: z.string(),
        change: z.enum(['added', 'removed', 'updated']),
        from: z.string().optional(),
        to: z.string().optional(),
        file: z.string(),
      }),
    ),
    envVars: z.array(z.object({ name: z.string(), value: z.string(), file: z.string() })),
    migrations: z.array(z.string()),
    migrationTables: z
      .array(z.object({ path: z.string(), tables: z.array(z.string()) }))
      .optional(),
  }),
  /** Public API changes of the release, one line each, when they could be computed. */
  apiChanges: z.array(z.string()).optional(),
  /** Changed paths of the release that the APPROVALS.md blocked list matches. */
  blockedPaths: z.array(z.string()),
  /** Changed paths of the release, for auto-approve. */
  paths: z.array(z.string()),
  /**
   * What could not be read in full: the merge requests inside (listing failed or capped), their
   * open findings (failed, or past the first 40) or the release's changed paths. Auto-approve
   * declines while any is listed.
   */
  unchecked: z.array(z.enum(['mergeRequests', 'findings', 'paths'])).optional(),
})

/** What a release overview found. */
export type ReleaseOverview = z.infer<typeof releaseOverviewSchema>
