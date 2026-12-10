# @holtkeeper/settings

Settings that differ per folder or repository: audit policy, AI budgets, plus a few global ones such as the AI provider agents use. Each setting key can have entries for several scopes; the most specific one covering a repository wins.

## Definitions

```ts
defineSetting({
  key: 'review.defaults',
  label: 'Holtkeeper defaults',
  description: '...',
  section: 'Reviews',
  schema: reviewDefaultsOffSchema,
  default: null, // what applies where no entry covers a repository; null when nothing does
  secret?: true, // sealed in storage, never sent to clients
  global?: true, // one value for every repository: only `{ all: true }` entries
})
```

Built in: `llm.provider` (global; the id or name of an AI provider credential, see [@holtkeeper/agent](../../agent/docs/README.md#providers); its schema carries `"x-credential": "ai-provider"` so the UI offers a credential picker; `"x-credential": "github"` offers credentials of kind `github`, `"ai-sdk"` those of kind `ai-sdk`, any other family every credential; tasks run on the fixed tiers of `@holtkeeper/agent`), `llm.tiers` (label **Models**, global, section `AI`, `llmTiersSchema` `{ fast?, main?, deep? }`, each a list of up to 8 `modelRouteSchema` `{ model, credential?, effort? }` most preferred first, default `null`: the models a tier runs on and falls back to; `model` is an id as the credential lists it, the id without its vendor or `<family>@latest`; `credential` (`"x-credential": "ai-provider"`) defaults to `llm.provider`'s; `effort` is `low`, `medium` or `high`, unset the tier's; see [@holtkeeper/server](../../../apps/server/docs/README.md)), `llm.budget` (see [@holtkeeper/ai-usage](../../ai-usage/docs/README.md)), `review.assets` (label **Image checks**, section `Reviews`, `reviewAssetsSchema`: `enabled`, `ignore` globs and per-check switches and limits for `oversized` (`warnKb` 500, `errorKb` 1000, never below `warnKb`), `dimensions` (`maxPx` 2560), `legacyFormat` (`minSavingPct` 5, `minBytes` 8192) and `couldBeSvg`; `defaultReviewAssets` when no entry applies; the review reads it per repository, see [@holtkeeper/review](../../review/docs/README.md#image-checks)), `audit.allowlist`, `audit.allowlistPolicy` (`allowlistPolicySchema`: `maxDays` (optional, 1–3650: new and renewed allowlist entries must expire within that many days) and `requireReason` (default `true`); the default `{ requireReason: true }` sets no expiry cap; whoever writes allowlist entries enforces it), `review.defaults` (label **Holtkeeper defaults**, section `Reviews`, `reviewDefaultsOffSchema` `{ off: [{ id, by, byName?, at, reason? }] }`, default `{ off: [] }`: the default review practice items turned off for the covered repositories, with who, when and why; the most specific entry wins as a whole and unknown ids are ignored; written through the Rules tab, see [@holtkeeper/review](../../review/docs/README.md#holtkeeper-defaults)), `mergeRequests.review` (label **Merge request reviews**, section `Merge requests`, `mergeRequestReviewSchema` `{ mode: 'automatic' } | { mode: 'requested', offer (default true) }` plus `reason?`, default `{ mode: 'automatic' }`: whether Holtkeeper reviews merge requests on its own, offers a review on new ones, or reviews only when asked; see [Merge request reviews](#merge-request-reviews)), `mergeRequests.mcpPromo` (label **MCP suggestion in reviews**, global, section `Merge requests`, `mergeRequestMcpPromoSchema` `{ enabled (default true) }`: whether review messages suggest the MCP server to authors who do not use it), `access.catalogReach` (label **Catalog reach**, global, section `Access`: `off`, `metadata` or `snippets`, default `defaultCatalogReach` = `snippets`; how far people and agents read catalog facts past the repositories their grants cover, one level for everyone with no exceptions; the schema carries `"x-labels"` with a plain label per level; see [@holtkeeper/server](../../../apps/server/docs/README.md#catalog-reach)), `mcp.ask` (label **Ask over MCP**, global, section `AI`, `mcpAskSchema`: `enabled` (default `false`, the instance-wide switch for the MCP tool `ask`, see [@holtkeeper/server](../../../apps/server/docs/README.md#ask)), `perAnswerUsd` 0.3 (at most 2), `perPersonPerDay` 30, `weeklyUsd` 15). The server also registers `commits.conventions` (see [@holtkeeper/commit-conventions](../../commit-conventions/docs/README.md)) and the release settings `releases` and `releases.announce` (label **Release announcements**, section `Releases`, edited under Settings › Integrations: Slack channels that get a message per new version; see [@holtkeeper/release](../../release/docs/README.md#announcements) and [Release announcements](../../../apps/server/docs/slack.md#release-announcements)), and `security.alerts` (label **Urgent vulnerability alerts**, global, section `Audit`, edited under Settings › Integrations: Slack channels that get a message per urgent advisory; see [@holtkeeper/vuln-triage](../../vuln-triage/docs/README.md) and [Urgent vulnerability alerts](../../../apps/server/docs/slack.md#urgent-vulnerability-alerts)), and `slack.mergeRequestMarks` (label **Slack merge request marks**, global, section `Integrations`: `{ enabled (default false), channels (default all), emoji }`, extra emoji for open threads of people, approvals and merges on Slack messages linking merge requests; see [Merge request marks](../../../apps/server/docs/slack.md#merge-request-marks)). Every definition has a `default`: the value the code reading the setting uses when no entry covers a repository, typed as the schema's output, or `null` when nothing applies until someone sets it (`llm.provider`). It describes behavior without an entry and is never written to the store; values a fresh install starts with are `defaultSettings` below. `analyzerSettings` fills it for `analyzers.<kind>` with what the options schema fills in by itself. Plugins add their own; the server validates values against the schema and exposes it as JSON Schema so the UI can build forms. A `global` setting accepts only entries for `{ all: true }`: the server refuses other scopes and the panel offers no scope picker for it. When `schema` cannot describe the shape (a refined record that checks fields one by one, like `analyzers.<kind>`), `form` gives the shape shown to editors instead. `help` is optional Markdown guidance the panel shows next to the setting and its editor: what it changes, how its scopes combine and recommended values; `description` stays the one-line summary. A schema (or `form`) carrying `"x-editor": "<name>"` asks the panel for a dedicated editor instead of the generated form; The panel ships `merge-request-policies` and `trackers`. Analyzers name theirs with `Analyzer.editor`, which the server puts on the `analyzers.<kind>` form.

`presets` lists ready-made values (`{ id, label, description?, value }`, each passing `schema`) that the panel offers in a **Preset** picker. Applied to an object value a preset sets its own fields and keeps the others, so partial presets combine; other values are replaced. Built in: `llm.budget` (`default`, `learn`, `small-team`). Analyzers declare theirs as `Analyzer.presets` (options instead of `value`), which `analyzerSettings` turns into presets of `analyzers.<kind>`, e.g. the license policies of [@holtkeeper/licenses](../../licenses/docs/README.md#presets).

## Defaults on a fresh install

`seedDefaultSettings({ store, definitions, defaults?, now? })` writes `defaults` (default `defaultSettings`) for `{ all: true }` when the store holds no settings at all, and only once per store: the first call records `settings:defaults-seeded` in `Store.kv` (atomically through `compareAndSet`, so concurrent servers seed once), and later calls do nothing, even after every setting was removed. A store that already has settings is marked and left alone. Without `kv` the empty store is the only check; entry ids are stable (`default:<key>`), so concurrent seeding writes the same entries. Unknown keys, secret settings and values their schema rejects are skipped. Entries are `updatedBy: 'system'` and the run is audited as `setting.seed` by the system actor with `details.keys`. The server calls it at startup.

| Key          | Default                                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `llm.budget` | preset `default`: `block` above $150 a week, the last $25 kept for interactive work                                                                       |
| `llm.tiers`  | `fast` `claude-haiku@latest` (low), `main` `claude-sonnet@latest` (medium), `deep` `claude-sonnet@latest` (high)                                          |
| `polling`    | `enabled`, every `5m`, `1h` while webhooks deliver (`defaultPolling` of [@holtkeeper/updates](../../updates/docs/README.md#setting), added by the server) |

## Analyzers turned off

`repo.analyzers` (label **Analyzers off**, section `Repositories`) is not built in: the server registers `repoAnalyzersSetting(analyzers)` with the analyzers it runs (`SwitchableAnalyzer`: `kind`, `label`), so `off` accepts only their kinds and its JSON Schema lists them as an enum with `x-labels`. Values are `{ off, reason? }` (`repoAnalyzersSchema`, the shape readers parse with): `off` defaults to `[]`, `reason` (1–500 characters after trimming) says why. The default is `{ off: [] }`. The most specific entry wins as a whole, so a repository entry `{ off: [] }` turns a folder's analyzers back on. `resolveRepoAnalyzers(entries, repo)` returns `{ off, reason?, entry? }` (a secret or invalid winning value counts as the default, with no entry; `reason` only while something is off); `analyzerOff(entries, repo, kind)` gives `{ reason? }` when `kind` is off. What turning an analyzer off changes is in [@holtkeeper/server](../../../apps/server/docs/policies.md#analyzers-turned-off).

## Merge request reviews

`mergeRequests.review` values are `{ mode: 'automatic', reason? }` or `{ mode: 'requested', offer, reason? }` (`mergeRequestReviewSchema`; `mergeRequestReviewModes` lists the modes; `offer` defaults to `true`):

| Value                       | New merge request                   | Push     | Mention, `/holtkeeper review`, thread reply | Auto-approve |
| --------------------------- | ----------------------------------- | -------- | ------------------------------------------- | ------------ |
| `automatic`                 | reviewed                            | reviewed | answered                                    | allowed      |
| `requested`, `offer: true`  | one note with a Start review button | nothing  | answered                                    | allowed      |
| `requested`, `offer: false` | nothing                             | nothing  | answered                                    | never        |

`reason` (1–500 characters after trimming) says why. The most specific entry wins. A stored legacy `{ mode: 'silent' }` reads as `{ mode: 'requested', offer: false }`. `resolveMergeRequestReview(entries, repo)` returns the winning value with `reason?` and `entry?`, or the default without one; a secret or invalid winning value counts as the default (automatic). A person's own preference and a merge request's opt-out come after the repository mode; what each mode changes is in [@holtkeeper/server](../../../apps/server/docs/policies.md#merge-request-review-modes). The retired `mergeRequests.comments` was converted by a store migration (off → silent, on → automatic).

## Review mode migration

`planReviewModeMigration(entries, now)` is the pure plan the server applies once to move the retired read-only and silent settings into `mergeRequests.review` (`ReviewModeMigration { puts, removes, notes }`):

- `repo.freeze` entries in force with `frozen` true, true `repo.readOnly` entries and silent `mergeRequests.review` entries become `{ mode: 'requested', offer: false }` at the same scope, with the same reason;
- a lift (`frozen: false`) becomes `{ mode: 'automatic' }` only where no `mergeRequests.review` entry exists at its scope, else it is dropped;
- entries of one scope merge into one, the stricter value winning (requested without offer, then requested, then automatic); the existing review entry keeps its id;
- expired entries are dropped; an `until` still ahead is lost (`until-lost` note), the converted entry lasting until removed;
- running it on its own output changes nothing.

Entries are written by `REVIEW_MODE_MIGRATION_ACTOR`. The server's run is described in [policies](../../../apps/server/docs/policies.md#review-mode-migration).

## Stale keys

`unknownSettingKeys(definition, value)` lists the keys of a stored value the definition's `form` (else `schema`) strips on parse, nested object fields included as dotted paths (`limits.min`), as `UnknownSettingKey { key, movedTo? }`. Schemas that keep (`loose`) or refuse (`strict`) extra keys, non-object values and secret settings give none. `movedTo` comes from the definition's optional `movedKeys` (dotted path → where the option lives now, e.g. `{ allowlist: 'audit.allowlist' }`). It only reports: stored values are never rewritten. The server puts the result on listed and resolved entries.

## Retired keys

`retiredSettingKeys` lists keys Holtkeeper no longer reads: the old model settings (`llm.model`, `llm.models`), prose instructions that moved to rules (`review.instructions`, `agent.instructions`), the settings of the old knowledge base (`agent.tools`, `knowledge.autoAccept`, `knowledge.embeddings`, `learnings.autoAccept`, `guide.autoAccept`) and of learnings and panel rules (`learnings.approvalDelayDays`, `learnings.expiryDays`, `repo.tests`, `commits.conventions`; SQLite migration 44 and Postgres migration 43 delete their rows), the options of removed analyzers (`analyzers.changelog`, `analyzers.delivery`, `analyzers.fleet`, `analyzers.port`, `analyzers.quality`, `analyzers.release-risk`, `analyzers.warmup`) the boolean `repo.readOnly` and its successor `repo.freeze` (the server converts their entries to `mergeRequests.review` once, see [Review mode migration](#review-mode-migration)), `slack.reviews`, the channel binding of the Slack review status, which now covers every channel the app is in, and `mergeRequests.comments`, replaced by `mergeRequests.review` (SQLite migration 45 and Postgres migration 44 convert non-secret rows). `isRetiredSetting(key)` checks one. The resolvers below return nothing for them, and the server hides their definitions and stored entries and refuses new values, so stored rows with values no schema accepts never break validation. The rows stay in the store until a one-off cleanup removes them; never reuse a retired key for a new setting.

## Resolution

`resolveSetting(entries, key, repo)` picks, among entries whose scope covers the repository, the most specific:

1. exact repository paths (`acme/round/web`)
2. path globs, more literal leading folders first (`acme/round/**` before `acme/**`; `acme/*/web` pins one folder)
3. everything

A scope with several entries ranks by its broadest one. A deeper folder's entry therefore beats its parent folder's, and any folder's beats an entry for everything.

Ties go to the most recently updated entry; retired keys never resolve. The ranking is `scopeSpecificity` of [@holtkeeper/access](../../access/docs/README.md), shared with merge request policies and AI budgets. `resolveSettings(entries, repo)` resolves every key at once. `settingCascade(entries, key, repo)` lists every covering entry in override order (the one that applies first, then the ones it overrides from narrow to broad) and `settingCascades(entries, repo)` does that for every key with a covering entry; the API exposes both as `GET /api/settings/resolve?repo=forge:path` (`settings` with the winners, `cascade` with the full lists).

`effectiveSettings(definitions, entries, repo)` gives one row per definition, in order and without retired keys: the single entry that applies as a whole (`entry`, absent when `definition.default` applies) and the covering entries it overrides (`overridden`, narrow to broad). Values are never merged field by field, a `global` definition counts only entries scoped `{ all: true }`, and entries of keys without a definition are ignored. It backs the resolver rows of `GET /api/settings/resolve`.

Rules for review and agents are not settings: they are repository rules files and panel rules, see [@holtkeeper/rules](../../rules/docs/README.md).
