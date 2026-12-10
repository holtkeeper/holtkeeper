import { allowlistSchema } from '@holtkeeper/vuln'
import { z } from 'zod'

/** A setting that can be set per scope (everything, repository path patterns). */
export interface SettingDefinition<Schema extends z.ZodType = z.ZodType> {
  key: string
  label: string
  description: string
  /** Section in the UI, e.g. `AI`, `Audit`. */
  section: string
  schema: Schema
  /**
   * What applies to a repository no entry covers, as the code that reads the setting sees it;
   * `null` when nothing applies until someone sets it. A non-null default passes `schema`.
   */
  default: z.output<Schema> | null
  /**
   * Shape described to editors as JSON Schema when `schema` cannot carry it, e.g. a refined record
   * that checks fields one by one. Defaults to `schema`.
   */
  form?: z.ZodType
  /** Secret values are sealed in storage and never sent back to clients. */
  secret?: boolean
  /** Only one value for every repository: entries must have the scope `{ all: true }`. */
  global?: boolean
  /**
   * Guidance shown next to the editor, in Markdown: what the setting changes, how scopes combine
   * for it and recommended values. `description` stays the one-line summary.
   */
  help?: string
  /**
   * Ready-made values editors can start from. Each value passes `schema`; applied to an object
   * value, a preset sets its own fields and keeps the others.
   */
  presets?: SettingPreset[]
  /**
   * Value keys (dotted paths) that moved to another setting, with where they live now, e.g.
   * `{ allowlist: 'audit.allowlist' }`. Stored values still carrying them are flagged by
   * `unknownSettingKeys` with that hint; nothing migrates them.
   */
  movedKeys?: Record<string, string>
}

/** A named value of a setting, offered by editors as a starting point. */
export interface SettingPreset {
  /** Unique within the setting. */
  id: string
  label: string
  /** One or two sentences on when to pick it. */
  description?: string
  value: unknown
}

export const defineSetting = <Schema extends z.ZodType>(definition: SettingDefinition<Schema>) =>
  definition

export const llmProvider = defineSetting({
  key: 'llm.provider',
  label: 'AI provider',
  description:
    'AI provider from Credentials used by every agent task; its key and endpoint live in the credential.',
  section: 'AI',
  global: true,
  help: `Pick the AI provider credential agents use. The key, endpoint and kind live in **Credentials**, so rotating a key never touches settings.

- One provider serves every repository; its credential scope must cover the repositories agents work on.
- Tasks run on fixed tiers. **Models** (\`llm.tiers\`) picks the models of each tier and their fallbacks; a tier it leaves out runs on the newest Claude model the provider lists: Haiku for summaries and classification, Sonnet for reviews, replies and changes, Opus for deep reviews.`,
  default: null,
  schema: z.string().trim().min(1).meta({ 'x-credential': 'ai-provider' }),
})

/** One model a tier may run on, in `llm.tiers`. */
export const modelRouteSchema = z.object({
  /**
   * Model id as the credential lists it (`google/gemini-4-carbon`), without the vendor
   * (`gemini-4-carbon`), or the newest of a family (`claude-sonnet@latest`).
   */
  model: z.string().trim().min(1),
  /** Id or name of an AI provider credential; unset: the credential `llm.provider` names. */
  credential: z.string().trim().min(1).optional().meta({ 'x-credential': 'ai-provider' }),
  /** Reasoning effort; unset: the tier's (fast low, main medium, deep high). */
  effort: z.enum(['low', 'medium', 'high']).optional(),
})

/** A `llm.tiers` route. */
export type ModelRouteSetting = z.output<typeof modelRouteSchema>

const tierRoutesSchema = z.array(modelRouteSchema).max(8).optional()

/** Value of `llm.tiers`: the models of each tier, most preferred first. */
export const llmTiersSchema = z.object({
  fast: tierRoutesSchema,
  main: tierRoutesSchema,
  deep: tierRoutesSchema,
})

/** A parsed `llm.tiers` value. */
export type LlmTiers = z.output<typeof llmTiersSchema>

export const llmTiers = defineSetting({
  key: 'llm.tiers',
  label: 'Models',
  description:
    'Models of each tier in order of preference; when one fails, the task moves to the next. Unset tiers run on the newest Claude model of the provider.',
  section: 'AI',
  global: true,
  help: `Picks the models agent tasks run on. Every task asks for a tier:

- **fast**: summaries, classification, translation and size estimates.
- **main**: reviews (also each part of a split review), replies, verification and changes.
- **deep**: deep reviews, the cross-part pass of split reviews and verification of serious findings.

Each tier is a list, most preferred first. A task runs on the first model; when that model is unavailable (overloaded, rate limited, unknown, refused key or balance, a network failure) the task starts over on the next one, and the failed model waits behind the others for five minutes. A task that already changed files does not start over.

- **model**: the id as the credential lists it (\`google/gemini-4-carbon\`), the id without the vendor (\`gemini-4-carbon\`), or the newest of a family (\`claude-sonnet@latest\`). Models the credential does not list are skipped.
- **credential**: the AI provider credential to use; unset, **AI provider** (\`llm.provider\`).
- **effort**: reasoning effort; unset, the tier's. Some tasks set their own.

After the list, every tier still falls back on the newest Claude model of its family that **AI provider** lists (Haiku, Sonnet, Opus).`,
  default: null,
  schema: llmTiersSchema,
})

export const llmBudget = defineSetting({
  key: 'llm.budget',
  label: 'AI budget',
  description:
    'Weekly spending limit in USD for agent runs, from Monday 00:00 in the instance time zone, with a reserve only work a person started may use. block refuses runs that would go over it and stops runs that reach it, warn only records. Default $150 a week with a $25 reserve.',
  section: 'AI',
  help: `Caps what agent runs may spend each week, in USD. The week starts on Monday 00:00 in the instance time zone.

- **weeklyUsd** (default 150) is the limit for the week.
- **reserveUsd** (default 25) is kept for work a person started (a click in the panel, chat, a command on a merge request). Automatic work (schedules, triggers, webhooks) stops at \`weeklyUsd - reserveUsd\`.
- A run is refused when this week's spend plus its expected cost would go over its limit, and a running agent stops once it spends what is left.
- **block** (default) refuses and stops runs; refused jobs show as blocked by budget. **warn** only records the overrun.
- **warnPercent** (default 80) is the share of \`weeklyUsd\` at which the budget shows as close to the limit. People who may change the budget then get one Inbox item for that week; it never blocks.
- Without a global budget the defaults apply to everything. The most specific repository budget applies on top of the global one.`,
  default: { weeklyUsd: 150, reserveUsd: 25, action: 'block', warnPercent: 80 },
  schema: z.object({
    weeklyUsd: z.number().positive().default(150),
    reserveUsd: z.number().min(0).default(25),
    action: z.enum(['block', 'warn']).default('block'),
    warnPercent: z.number().int().min(1).max(100).default(80),
  }),
  presets: [
    {
      id: 'default',
      label: 'Weekly cap',
      description: 'Block above $150 a week; the last $25 is kept for work people start.',
      value: { weeklyUsd: 150, reserveUsd: 25, action: 'block', warnPercent: 80 },
    },
    {
      id: 'learn',
      label: 'Learn the spend',
      description: 'Warn above $150 a week without stopping anything.',
      value: { weeklyUsd: 150, reserveUsd: 25, action: 'warn', warnPercent: 80 },
    },
    {
      id: 'small-team',
      label: 'Small team cap',
      description: 'Block above $40 a week; the last $10 is kept for work people start.',
      value: { weeklyUsd: 40, reserveUsd: 10, action: 'block', warnPercent: 80 },
    },
  ],
})

export const auditAllowlist = defineSetting({
  key: 'audit.allowlist',
  label: 'Allowlist',
  description: 'Advisories to ignore, each with a reason and optionally an expiry date.',
  section: 'Audit',
  help: `Advisories audits should ignore. Give every entry a **reason** reviewers can check and, ideally, an **expiry** date so the exception is revisited.

Prefer a narrow scope: allow an advisory for the one repository that cannot upgrade, not for everything.`,
  default: [],
  schema: allowlistSchema,
})

/** Value of `audit.allowlistPolicy`: limits on the entries people add to `audit.allowlist`. */
export const allowlistPolicySchema = z.object({
  /** Longest an entry may stay before it expires, in days; unset allows entries without expiry. */
  maxDays: z.number().int().min(1).max(3650).optional(),
  /** New and renewed entries must say why the advisory is accepted. */
  requireReason: z.boolean().default(true),
})

export type AllowlistPolicy = z.infer<typeof allowlistPolicySchema>

export const auditAllowlistPolicy = defineSetting({
  key: 'audit.allowlistPolicy',
  label: 'Allowlist rules',
  description:
    'Limits on allowlist entries: how many days an entry may last at most and whether it needs a reason.',
  section: 'Audit',
  help: `Keeps the allowlist honest.

- **maxDays**: new and renewed entries must expire within this many days. Unset allows entries without an expiry date.
- **requireReason** (default on): new and renewed entries must say why the advisory is accepted.

Entries already stored are not changed; the limits apply the next time someone adds or renews one.`,
  default: { requireReason: true },
  schema: allowlistPolicySchema,
})

/**
 * Value of `repo.freeze`: whether Holtkeeper must not change the repository (`frozen`, default
 * `true`), why, and optionally the moment the entry stops counting. A frozen entry needs a reason;
 * on a lift (`frozen: false`, which lifts a broader freeze for its scope) an empty one is dropped.
 * Without `until` it lasts until removed.
 */
export const repoFreezeSchema = z
  .object({
    frozen: z.boolean().default(true),
    reason: z.string().trim().max(500).optional(),
    until: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((value) => !value.frozen || !!value.reason, {
    message: 'a freeze needs a reason',
    path: ['reason'],
  })
  .transform(({ reason, ...rest }): typeof rest & { reason?: string } =>
    reason ? { ...rest, reason } : rest,
  )

/** A parsed `repo.freeze` value; `frozen` is always set. */
export type RepoFreeze = z.infer<typeof repoFreezeSchema>

/** Per-repository `repo.freeze` setting: the most specific entry in force wins. */
export const repoFreeze = defineSetting({
  key: 'repo.freeze',
  label: 'Read-only',
  description:
    'Only analyze, with a reason and an optional end: never comment, review, open merge requests, push or react to merge request events.',
  section: 'Repositories',
  help: `Add repositories Holtkeeper should only read: shared libraries, vendored code, repositories other people own, a code freeze.

- **frozen** (default on): off makes the entry a lift, so its scope stays writable under a broader freeze.
- **reason** says why, so others know whom to ask before changing it. A freeze needs one; on a lift it is recommended and shown as "Writable here: <reason>".
- Anyone who may change settings of a folder or repository can lift a broader freeze there, including one set for everything: a lift is an ordinary entry, and the most specific entry wins.
- **until** ends the entry at that moment; leave it empty for one that lasts until the entry is removed. An entry past its end no longer counts, and the next broader entry applies again.
- Analyses, schedules, tag-triggered jobs and links between repositories keep working.
- Every change through the forge is refused before it is sent: comments, reviews, thread replies, labels, merges, branches, commits, tags, pipeline jobs, deploy keys and project webhooks. Jobs that try one fail with a read-only error.
- Merge request, comment and pipeline events of the repository are ignored, so no policies, reviews or commands run for it.

Set it for everything to make Holtkeeper a pure analytics tool, or for a folder or repository pattern only. The most specific entry wins, so a repository entry with frozen off keeps one repository of a frozen folder writable.`,
  default: null,
  schema: repoFreezeSchema,
  form: z
    .object({
      frozen: z.boolean().default(true),
      reason: z.string().max(500),
      until: z.iso.datetime({ offset: true }).optional(),
    })
    .default({ frozen: true, reason: '' }),
})

/** One image check of `review.assets` that only has a switch. */
const assetRuleSchema = z.object({ enabled: z.boolean().default(true) })

/**
 * Value of `review.assets`: the deterministic image checks a merge request review runs on changed
 * image files, each with a switch and its thresholds. Fields left out take their defaults.
 */
export const reviewAssetsSchema = z.object({
  enabled: z.boolean().default(true),
  ignore: z.array(z.string().trim().min(1).max(300)).max(100).default([]),
  oversized: z
    .object({
      enabled: z.boolean().default(true),
      warnKb: z.number().int().min(1).max(100_000).default(500),
      errorKb: z.number().int().min(1).max(100_000).default(1000),
    })
    .refine((value) => value.errorKb >= value.warnKb, {
      message: 'errorKb must not be below warnKb',
      path: ['errorKb'],
    })
    .default({ enabled: true, warnKb: 500, errorKb: 1000 }),
  dimensions: z
    .object({
      enabled: z.boolean().default(true),
      maxPx: z.number().int().min(16).max(100_000).default(2560),
    })
    .default({ enabled: true, maxPx: 2560 }),
  legacyFormat: z
    .object({
      enabled: z.boolean().default(true),
      minSavingPct: z.number().min(0).max(100).default(5),
      minBytes: z.number().int().min(0).max(100_000_000).default(8192),
    })
    .default({ enabled: true, minSavingPct: 5, minBytes: 8192 }),
  couldBeSvg: assetRuleSchema.default({ enabled: true }),
})

/** A parsed `review.assets` value with every field set. */
export type ReviewAssets = z.infer<typeof reviewAssetsSchema>

/** `review.assets` when no entry applies. */
export const defaultReviewAssets: ReviewAssets = reviewAssetsSchema.parse({})

/** Per-repository `review.assets` setting: the most specific entry wins. */
export const reviewAssets = defineSetting({
  key: 'review.assets',
  label: 'Image checks',
  description:
    'Checks of changed image files in merge request reviews: size, dimensions, legacy formats, images that could be SVG.',
  section: 'Reviews',
  help: `Merge request reviews check every added or changed image file and hand the results to the AI reviewer, which keeps the ones that matter in the summary note.

- **enabled** (default on): off skips the image checks.
- **ignore**: path globs of images never checked, e.g. \`fixtures/**\`.
- **oversized**: warn above \`warnKb\`, error above \`errorKb\`.
- **dimensions**: flag images wider or taller than \`maxPx\`.
- **legacyFormat**: suggest WebP or AVIF for PNG, JPEG, GIF and BMP files of at least \`minBytes\` when the expected saving reaches \`minSavingPct\`.
- **couldBeSvg**: flag small palette images and icons or logos that could be SVG.

Set it for everything or per repository from the repository's Rules tab; the most specific entry wins.`,
  default: defaultReviewAssets,
  schema: reviewAssetsSchema,
})

/**
 * Value of `repo.analyzers`: analyzer kinds that never run automatically on the repository and,
 * optionally, why. The most specific entry wins, so `{ off: [] }` turns them back on underneath.
 */
export const repoAnalyzersSchema = z.object({
  off: z.array(z.string().trim().min(1)).max(100).default([]),
  reason: z.string().trim().min(1).max(500).optional(),
})

/** A parsed `repo.analyzers` value; `off` is always set, `reason` only when given. */
export type RepoAnalyzers = z.infer<typeof repoAnalyzersSchema>

/** Key of the per-repository `repo.analyzers` setting. */
export const repoAnalyzersKey = 'repo.analyzers'

/** An analyzer `repo.analyzers` may turn off: its kind and the name people see. */
export interface SwitchableAnalyzer {
  kind: string
  label: string
}

/**
 * The `repo.analyzers` definition for the analyzers a server runs: `off` accepts only their kinds,
 * labelled for editors with `x-labels`. Register it next to the built-in settings.
 */
export function repoAnalyzersSetting(analyzers: readonly SwitchableAnalyzer[]) {
  const kinds = [...new Set(analyzers.map((analyzer) => analyzer.kind))]
  const labels = Object.fromEntries(analyzers.map((analyzer) => [analyzer.kind, analyzer.label]))
  const [first, ...rest] = kinds
  const kind =
    first === undefined ? z.never() : z.enum([first, ...rest]).meta({ 'x-labels': labels })
  return defineSetting({
    key: repoAnalyzersKey,
    label: 'Analyzers off',
    description:
      'Analyzers that never run automatically on the covered repositories, with a reason. Their results show as off instead of missing or stale.',
    section: 'Repositories',
    help: `Turn analyzers off for repositories they make no sense for: a vulnerability audit of a values-only repository, CI history of a mirror.

- **off**: the analyzer kinds to leave out. Leave it empty in a narrower entry to turn every analyzer back on there.
- **reason** says why; the panel shows it wherever it says "Off".

Set it for everything, a folder or a repository pattern. The most specific entry wins as a whole, so repeat kinds a narrower entry should keep off.

For an analyzer that is off:
- It is never queued automatically (events, triggers, schedules, freshness, new repositories) and counts as skipped in Ops › Automation; a manual run still goes ahead.
- Repository health and the repository overview show "Off" instead of a result, and its stale records leave repository freshness.
- An audit that is off leaves Supply › Security (findings, latest runs, the fleet figures), the advisories of Supply › Libraries and of the MCP tool \`evaluate_dependency\`, and Needs attention on Home; other analyzers leave the stale-analysis items there.`,
    default: { off: [] },
    schema: repoAnalyzersSchema.extend({
      off: z.array(kind).max(100).default([]),
    }),
  })
}

/** How Holtkeeper treats merge requests of a repository: on its own, when asked, or silently. */
export const mergeRequestReviewModes = ['automatic', 'requested', 'silent'] as const

/** One of `mergeRequestReviewModes`. */
export type MergeRequestReviewMode = (typeof mergeRequestReviewModes)[number]

/**
 * Value of `mergeRequests.review`: whether merge requests of the repository are reviewed on their
 * own (`automatic`), only when someone asks (`requested`) or with nothing posted unless the bot is
 * mentioned (`silent`), and why. The most specific entry wins.
 */
export const mergeRequestReviewSchema = z.object({
  mode: z
    .enum(mergeRequestReviewModes)
    .default('automatic')
    .meta({
      'x-labels': {
        automatic: 'Automatic',
        requested: 'Only when requested',
        silent: 'Silent',
      },
    }),
  reason: z.string().trim().min(1).max(500).optional(),
})

/** A parsed `mergeRequests.review` value; `mode` is always set, `reason` only when given. */
export type MergeRequestReview = z.infer<typeof mergeRequestReviewSchema>

/** Per-repository `mergeRequests.review` setting: the most specific entry wins; automatic by default. */
export const mergeRequestReview = defineSetting({
  key: 'mergeRequests.review',
  label: 'Merge request reviews',
  description:
    'Whether Holtkeeper reviews merge requests on its own, only when someone asks, or stays silent unless mentioned.',
  section: 'Merge requests',
  help: `How Holtkeeper treats the merge requests of the covered repositories.

- **automatic** (default): every non-draft merge request is reviewed when it opens, reopens, gets new commits or leaves draft.
- **requested**: no automatic review. On each merge request the bot posts one note saying automatic review is off, linking this setting, with a **Start review** button; anyone can press it, mention the bot or comment \`/holtkeeper review\` to review the current commit.
- **silent**: Holtkeeper posts nothing on its own: no review, no note, no answers to commands. Mentioning the bot or \`/holtkeeper review\` still reviews that merge request.
- **reason** says why, shown in the panel and in the note.

Set it for everything, a folder or a repository pattern. The most specific entry wins, so a repository entry \`automatic\` lifts a folder entry \`silent\`. Repository managers switch between automatic and requested on the repository's Rules tab; the silent list is kept here by admins. People can also turn automatic review off for their own merge requests on their Account page.

Unlike **Read-only** (\`repo.freeze\`), which refuses every change through the forge, this only decides when reviews run and what the bot says on merge requests.`,
  default: { mode: 'automatic' },
  schema: mergeRequestReviewSchema,
})

/** Value of `mergeRequests.mcpPromo`. */
export const mergeRequestMcpPromoSchema = z.object({ enabled: z.boolean().default(true) })

/** Global `mergeRequests.mcpPromo` setting: whether first review messages suggest the MCP server. */
export const mergeRequestMcpPromo = defineSetting({
  key: 'mergeRequests.mcpPromo',
  label: 'MCP suggestion in reviews',
  description:
    'Whether the first review message of a merge request suggests the MCP server to authors who do not use it yet.',
  section: 'Merge requests',
  global: true,
  help: `The first review message of a merge request ends with a short suggestion to connect a coding agent to Holtkeeper's MCP server, linking its setup page, when the author is not a Holtkeeper user yet or has no MCP token used in the last 30 days. Bot authors never see it.

- **enabled** (default on): off removes the suggestion everywhere.`,
  default: { enabled: true },
  schema: mergeRequestMcpPromoSchema,
})

/** Value of `mcp.ask`; every field has a default, so `{ enabled: true }` is enough. */
export const mcpAskSchema = z.object({
  enabled: z.boolean().default(false),
  /** Spend cap of one answer. */
  perAnswerUsd: z.number().positive().max(2).default(0.3),
  /** Questions one person may ask a day over all their tokens. */
  perPersonPerDay: z.number().int().min(1).max(500).default(30),
  /** Spend of `ask` per week; no question is answered once it is reached. */
  weeklyUsd: z.number().positive().max(150).default(15),
})

export type McpAsk = z.infer<typeof mcpAskSchema>

export const mcpAsk = defineSetting({
  key: 'mcp.ask',
  label: 'Ask over MCP',
  description:
    'Whether the MCP endpoint offers `ask`: one question answered by an agent over the other tools, with sources. Off until an admin turns it on.',
  section: 'AI',
  global: true,
  help: `\`ask\` lets a developer's agent put one question to Holtkeeper instead of chaining several tools. An agent answers it read-only, with the asker's own reach, and every statement names its source: a rule, a package version, a file, a document or a link. Sources nothing the run read backs are marked \`[unverified]\`, and an answer left without any source is not returned.

- **enabled** (default off): the switch for the whole instance. It also needs an AI provider.
- **perAnswerUsd** (default 0.3): spend cap of one answer.
- **perPersonPerDay** (default 30): questions one person may ask a day, over all their tokens. Repeating a question within ten minutes is answered from memory and not counted.
- **weeklyUsd** (default 15): what \`ask\` may spend a week, inside the AI budget; once reached, questions are refused until Monday.

A token's owner can still turn the Ask toolset off for that token.`,
  default: mcpAskSchema.parse({}),
  schema: mcpAskSchema,
})

/** Levels of `access.catalogReach`, from narrowest to widest. */
export const catalogReachLevels = ['off', 'metadata', 'snippets'] as const

export type CatalogReach = (typeof catalogReachLevels)[number]

/** What `access.catalogReach` is when nobody set it. */
export const defaultCatalogReach: CatalogReach = 'snippets'

export const accessCatalogReach = defineSetting({
  key: 'access.catalogReach',
  label: 'Catalog reach',
  description:
    'What everyone may read past the repositories their grants cover: nothing (off), the catalog (metadata) or the catalog with usage code (snippets). One level for the whole instance, without exceptions. Default snippets.',
  section: 'Access',
  global: true,
  help: `How far people and agents see catalog facts past the repositories their grants cover. Grants still decide everything else: findings, jobs, merge requests and releases of other repositories stay hidden at every level.

- **off**: only the repositories a person's grants cover. Agents working without an asker stay within the repository they work on.
- **metadata**: anyone who may read some repository also reads every repository's package and version inventory, public API, stack and tool versions, usage counts. Agents (reviews, chat, Guide, MCP tokens) get the same reach; chat replies stay within what the asker may read.
- **snippets** (default): metadata plus the code of how other repositories use a package (\`package_usage\` with code, upgrade call sites).

The level applies to every person and agent alike; there are no exceptions.`,
  default: defaultCatalogReach,
  schema: z.enum(catalogReachLevels).meta({
    'x-labels': {
      off: 'Repositories you can access only',
      metadata: 'Catalog',
      snippets: 'Catalog and usage code',
    },
  }),
})

/** Settings Holtkeeper knows about out of the box; plugins can register more. */
export const builtinSettings: SettingDefinition[] = [
  llmProvider,
  llmTiers,
  llmBudget,
  auditAllowlist,
  auditAllowlistPolicy,
  repoFreeze,
  reviewAssets,
  mergeRequestReview,
  mergeRequestMcpPromo,
  accessCatalogReach,
  mcpAsk,
]
