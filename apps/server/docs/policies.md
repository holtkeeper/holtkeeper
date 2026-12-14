# Policies

Part of the [@holtkeeper/server](README.md) docs.

Server side of Settings › Policies: policy drafts saved as one change, the license policy, the allowlist rules and the commit convention check. Setting resolution and the allowlist rules live in `setting-rules.ts`.

## `POST /api/settings/draft`

`PolicyDraftInput { changes }`, 1 to 50 changes, each `{ op: 'put', id?, key, scope, value }` or `{ op: 'remove', id }`. Every change is checked first, exactly as `PUT /api/settings` and `DELETE /api/settings/:id` check one (known, non-retired key; `global` keys only for everything; `settings:write` on the new and the stored scope; the key's schema; the allowlist rules below), and nothing is stored unless all pass: 400, 403 or 404 for the first that fails. A draft may change each entry once (400 otherwise) and may not hold secret settings (400: save those on their own). Then puts are stored, removals deleted, and one audit event `setting.draft` is written: target the first saved (or removed) entry, `changes` of every entry with fields prefixed `<key>#<id>.`, details `{ keys, saved, removed }`. Home lists it as "Saved N setting changes at once". Answers `PolicyDraftResult { saved: SettingView[], removed: string[] }`.

## Allowlist rules

`audit.allowlistPolicy` (`{ maxDays?, requireReason }`, default `{ requireReason: true }`) limits `audit.allowlist` entries. The policy that governs entries stored with a scope is the strictest combination of every `audit.allowlistPolicy` entry whose scope contains that scope: the smallest `maxDays` and a required reason when any of them asks for one (`allowlistPolicyFor`). A narrower scope can tighten the organization's rules but never loosen them. A draft that also changes policies is checked against the stored policies plus the drafted ones, by the same rule.

- `PUT /api/settings` and `POST /api/settings/draft` check every allowlist entry that is new or whose reason or expiry changed (entries are matched by advisory and package): under `requireReason` a blank reason is refused; with `maxDays` the entry needs an expiry no later than today plus `maxDays`. 400 names the entry and the latest allowed day. Unchanged entries pass, so tightening the policy never blocks unrelated edits.
- `POST /api/audits/allowlist/renew` checks the renewed entry the same way. It takes an optional `reason` that replaces the stored one; the audit event's `changes` carry `expires` and `reason`.

## License policy

`analyzers.licenses` options are the `licenses` analyzer's (see [@holtkeeper/licenses](../../../packages/licenses/docs/README.md)), including `review`, `devDependencies` and `exceptions`. `GET /api/licenses` (and the `ask` agent's `license_overview` tool) read the organization's entry, the newest scoped `{ all: true }` (`orgEntry`), and send `review`, `devDependencies` and `exceptions` along with the policy summary (`LicensePolicyRules`); repository rows count `excepted` packages.

## `POST /api/commit-conventions/check`

`CommitConventionsCheckInput { repo, message?, branch? }` (at least one of message and branch, else 400; `repo` as `forge:path` on a configured forge, else 400). Needs `analyses:read` on the repository, the same reach as the MCP tool. Reads the conventions through `commitConventionsReader` and checks them with `checkConventions`, the function `check_commit_message` uses. Answers `CommitConventionsCheckResult { ok, problems }`: each problem with `target`, `rule`, `message`, `severity` and `source`; `ok` when no problem is an `error`.

## Setting resolution for tools

`cascadeFor` resolves a key for a repository as `GET /api/settings/resolve` does (most specific scope, then newest; `global` keys only from entries for everything). The resolve route uses it.

## Analyzers turned off

`repo.analyzers` (`{ off, reason? }`, most specific entry wins as a whole; see [@holtkeeper/settings](../../../packages/settings/docs/README.md#analyzers-turned-off)) turns analyzers off on repositories they make no sense for. The server registers it with `repoAnalyzersDefinition(analyzers)` (in `jobs.ts`, next to `analyzerSettings`): `off` accepts the kinds of the repository-scope analyzers that run automatically (every one but `RUN_ONLY_ANALYZERS`), so `PUT /api/settings` and policy drafts refuse unknown kinds. `repo-analyzers.ts` reads it per call: `analyzerOffFor(store, config, repo, kind)` gives `{ reason? }` for an analyzer that is off. For such an analyzer:

- `automaticJobBlocker` answers `{ blocker: 'off', reason? }` (before `options`) for repository jobs, so `automaticJobReady` keeps webhook, tag and push events, merge request, pipeline and note policy intents and new repositories from queuing it, and a reply in a review thread queues no `review` while `review` is off; freshness decides it `skip` with the reason `turned off: <reason>` (or `turned off for this repository`) whether or not it is due, reading the setting once per pass; the scheduler and a schedule's **Run now** leave it out through `automaticSkip`. Group jobs, manual runs (Run job dialog, MCP `run_job`) and stored records are unaffected.
- Repository health gives the cell that judges it (`security` for `audit`, `licenses`) the neutral `Off` with the reason (or `OFF_FALLBACK`, `turned off for this repository`, the same text the overview card and freshness use), so it never counts as failing, and leaves its records out of `freshness`. The hub overview turns a card whose analyzers are all off into **Off** with the reason (Libraries when `depgraph` is off). The `jobs` cell still counts failed jobs of an off analyzer until they age out of its window.
- With `audit` off, `GET /api/repos` leaves out `latestAudit` (the fleet strip's vulnerability figures), `GET /api/audits/findings` (and MCP findings) leave the repository out, `GET /api/dependencies` and `GET /api/dependencies/library` (Supply › Libraries) build advisories without its audit, MCP `evaluate_dependency` leaves its audit out (`auditOff` of the catalog context, through `analyzerOffFilter`), and Home's Needs attention drops its vulnerability item. Home also leaves the records of every off analyzer out of stale analyses.

## Merge request review modes

The review is built in: every non-draft merge request of a tracked repository (in the fleet) is reviewed on open, reopen, new commits and leaving draft, unless something turns automatic review off. `review-mode.ts` decides per merge request, strongest first (`reviewModeFor`):

1. **Only when asked** — `mergeRequests.review` `{ mode: 'requested', offer: false }` (see [@holtkeeper/settings](../../../packages/settings/docs/README.md#merge-request-reviews)).
2. **The merge request's own opt-out** — someone pressed _No auto-review for this MR_ (or _Cancel review_); stored on the merge request's review gate (`optedOutAt`).
3. **Repository offer** — `mergeRequests.review` `{ mode: 'requested', offer: true }`.
4. **The author's preference** — the Holtkeeper user whose verified sign-in identity is the merge request author (`linkedUserOf`: the forge must be the sign-in provider's) turned _Review my merge requests automatically_ off in Account › Reviews (`prefs:<user>` in `Store.kv`, `reviews.automatic`). Unlinked and disabled authors count as automatic.
5. Otherwise **automatic**.

`jobs.onMergeRequest.analyzers` and `jobs.onLabel` no longer queue the review (any `isReviewAnalyzer` kind is dropped from them), and `repo.analyzers` cannot turn `review` off: it is not in that setting's list.

**Automatic review off** (levels 2–4): the first event posts one note on the merge request (`ensureOffNote` in `review-gate.ts`) saying why, with a signed _Start review_ button and a link to the repository setting or the author's preference. The note is posted once: a `ReviewGate` row (one per merge request, `Store.reviewGates`) is inserted first, so the webhook and polling never both post; a failed post removes the row so the next event retries. Asking for a review (`requestReview`): the button (`POST /act`), a note mentioning the bot (outside code spans, fenced code and quotes; `mentionsBot` of [@holtkeeper/chat](../../../packages/chat/docs/README.md)), `/holtkeeper review` or MCP `code_review`. Each request records who asked and how on the gate and queues one review of the current head (`trigger: 'command'`, `options.request: { via, by }`); a merge request gets at most `REQUEST_CAP` (10) requested reviews in 24 hours, after which the bot answers once that it is capped. A review already queued or running is not queued again. The off note is then edited to say the review started (time, who asked, the linked live status badge, the step line, _Cancel review_ with its hint right after it and the compact MCP banner), and the review's summary carries the _Auto-review off here_ chip, linked to the off note, with a line under the buttons saying new commits need another mention. Reviews queued automatically before automatic review was turned off are canceled when a worker picks them up (`reviewCancelReason`).

**Cancel / No auto-review** (`cancelReview`, actions `stop` and `cancel`): sets the merge request's opt-out, cancels its queued and running reviews, swaps the summary's _No auto-review for this MR_ for a red _Auto-review off for this MR_ button in the same place, and edits (or posts) the note: "Review canceled at HH:MM via link" with the step line stopped where it was, _Start review_ and the red button; with nothing to cancel, the off note with the same buttons. _Start review_ still works afterwards, and its review edits the note as it runs and ends. Clicking the red **Auto-review off for this MR** button (`resumeReview`, action `resume`) clears the opt-out, puts the summary button back and edits the note to say new commits start a review again (or to the off note when the repository or the author's preference keeps it off). Audited as `review.cancel`, `review.resume`; requests as `review.request`.

**Only when asked** (level 1, `ReviewMode.offer: false`; `quietFor(deps, repo)` tells it apart):

- **Nothing by itself.** Events, `jobs.onLabel` and policy `enqueue` intents queue no review, and no off note is posted (the gate level is `no-offer`). Reviews queued automatically before are canceled at pickup.
- **Answers people.** A mention, `/holtkeeper review`, the Start review button, MCP `code_review`, a manual `POST /api/jobs` and replies in the bot's threads are handled as in any other mode, with the usual 10-per-day cap.
- **Policies stay quiet.** Merge request policies run with `quiet`, so their `comment`, `label`, `approve`, `close`, `draft` and `assignReviewers` actions are `skipped` with `the repository is reviewed only when asked`, unless a person triggered them with a command. `webhook` and `enqueue` run as usual.
- **No auto-approve suggestion.** The Set up auto-approve banner is not posted; auto-approve works only when switched on in APPROVALS.md.
- Default-branch analyses, schedules and freshness are not affected.

The [Slack review status](slack.md) shows nothing for these repositories: new links get no emoji, and an emoji already on a message is removed at the merge request's next review change.

Gates of merge requests closed more than 30 days ago are pruned daily by the leader (`pruneReviewGates`).

A repository entry wins over a folder entry. Only callers with `settings:write` on everything write or remove `mergeRequests.review` entries through `PUT /api/settings`, `POST /api/settings/draft` and `DELETE /api/settings/:id`; people who manage one repository use `PUT /api/repos/review` (any of the three values, or `inherit`). Under a broader entry that offers nothing (an admin's former silent or read-only scope after the migration), a repository value that posts more, automatic or requested with the offer, also needs `settings:write` on that entry's scope (403 otherwise).

## Review mode migration

Holtkeeper no longer has read-only repositories (`repo.freeze`, and `repo.readOnly` before it) or the silent review mode. At startup, before anything handles events, `migrateReviewModes({ store, repos })` (`review-mode-migration.ts`) converts them once with `planReviewModeMigration` of [@holtkeeper/settings](../../../packages/settings/docs/README.md#review-mode-migration): read-only and silent scopes become `{ mode: 'requested', offer: false }` with their reason, a lift becomes the review value that applied under the freeze where its scope has no review entry, expired entries are dropped, and every listed repository is checked so none ends up posting more than before (a narrower entry is tightened or the repository gets its own entry). Every written or removed entry is audited as `settings.migrate` by the system actor with the old and new values; an `until` that could not be kept and every tightened or added entry are logged. A lease (`migration:review-modes`) keeps two servers from running it together: a server that finds it held waits up to two minutes for the marker `migration:review-modes:v1` in `Store.kv`, which makes later starts skip it; running it again changes nothing. The start fails after three failed attempts rather than serving unmigrated repositories.

## Tests

`test/policies.test.ts`: a draft over several keys with one audit event and its Home line, nothing stored when one change is refused or invalid, duplicate and unknown keys, allowlist rules on `PUT`, on a draft that changes the policy too and on renew, and the commit convention check with its permission and input errors. `test/repo-analyzers.test.ts` covers `repo.analyzers` in `automaticJobBlocker`, `automaticSkip` with `planSchedule` and its definition, and writing analyzers left out of frozen repositories; `webhooks` and `webhook-policies` tests cover merge request events, thread replies and policy intents of merge requests and pipelines, `schedules` a run by hand; `freshness`, `repo-health`, `repo-page`, `repos`, `findings`, `home`, `dependencies` and `api-surface` (`evaluate_dependency`) tests cover its effects. `test/review-triggers.test.ts` covers the review modes: automatic, requested (one off note), the author preference, silent, mention requests, the cap, action links (Start review, Cancel review), badges, the MCP suggestion and the first review message; `test/repo-review.test.ts` the repository review endpoint, its guard under a broader quiet scope and the admin-only `mergeRequests.review` writes of the settings API.
