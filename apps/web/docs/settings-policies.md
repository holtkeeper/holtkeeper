# Settings › Policies

Part of the web app's [Settings](README.md#settings) docs.

Route `/settings/policies`, body `features/settings/sections/PoliciesSection.tsx`, draft logic in `lib/policy-draft.ts`, endpoints and hooks in `api/settings-analyzers.ts`. The pages that own these keys (Licenses, Security, Stack, Reviews) keep editing the same entries.

## Editing for a scope

Every card edits the organization defaults (entries scoped `{ all: true }`): its own entry, else the setting's default. Repository overrides stay in the Resolver; merge request policies and freshness are edited in Settings › System.

Edits gather into one draft over every card (`PolicyDraft`: key → new value, or `null` to remove the scope's own entry with **Reset**). Setting a value back to the stored one drops it from the draft. **Save N changes** sends `draftChanges` to `POST /api/settings/draft` (all or nothing, one `setting.draft` audit event); **Discard** throws the draft away. The scope cannot change while the draft has edits. Without `settings:write` everything is read only.

## Cards

- **License policy** (`analyzers.licenses`): preset picker, three columns Allowed / Needs review / Denied (`allow`, `review`, `deny`), unknown licenses as Needs review or Denied (`unknown: warn | violation`), dev-only dependencies Checked too or Ignored (`devDependencies`), the repository license file switch, ignored packages, and an exceptions table (package, version, license, reason, approved by, until) with an inline form; new exceptions are approved by the signed-in person.
- **Security allowlist** (`audit.allowlistPolicy` and `audit.allowlist`): the longest an entry may last (`maxDays`, empty for no limit) and whether a reason is required, then the entries at the scope with Extend (expiry 30 days from today, or `maxDays` when shorter) and remove, and a form to add one. Entries added or changed in the draft show the problem the server would refuse them for (`allowlistRowProblem`, the same rule as the server).
- **Stack conventions** (`analyzers.stack`): the setting's own editor (`ValueEditor`, as in the entry dialog).
- **Analyzers off** (`repo.analyzers`, homed here: `settingsSections.policies.keys`; `AnalyzersOffPolicy`): toggles of the analyzers the definition's `off` enum offers, labelled from its `x-labels` (`analyzerOptions`), and, while one is off, a reason field; it writes `{ off }` or `{ off, reason }` (`analyzersOffValue`), keeping only offered kinds, so a stored kind the server no longer offers drops out on the next save instead of failing it. Off analyzers are never queued automatically and read **Off** in repository health and the hub overview. A repository turns them back on in the Resolver, where the generic form shows the same labelled toggles.
- **Merge request reviews** (`mergeRequests.review`, homed here: `settingsSections.policies.keys`; `MergeRequestReviewPolicy`): a segmented **Automatic / Only when someone asks** choice with a line on what the mode does; with the second, an **Offer a review on new merge requests** checkbox (default on) and a reason field. It reads stored values with `readReviewMode` (`lib/review-mode.ts`: a leftover `silent` shows as requested without the offer, as the server parses it) and writes `{ mode: 'automatic' }` or `{ mode: 'requested', offer }` (with `reason`) at the focused scope, so the cascade of scoped entries is the list (pattern → mode, reason). With the offer: one note with a Start review button per new merge request. Without it: Holtkeeper posts nothing by itself but answers mentions, commands and thread replies, and never auto-approves. People who manage a repository change the same setting on its Automatic review tab.
- A card whose entries at the scope carry keys the server flags as ignored (`unknownKeys`, see [@holtkeeper/server](../../server/docs/README.md#stale-option-keys)) shows a warning line under its header (`UnknownKeys`, text from `unknownKeysWarning`) naming each key as `<setting> › <key>` and where a moved one lives now, e.g. `analyzers.audit › allowlist (moved to audit.allowlist)`. Keys come from `focusUnknownKeys`, over every key the card edits; nothing is migrated.
- Cards carry `setting-<key>` anchors (`settingAnchor`), so settings search and the resolver land on them.

## Tests

`lib/policy-draft.test.ts`: values at a scope and inheritance, edits, resets and the changes they save, allowlist rows and their rule check, ignored keys at a scope. `lib/analyzers-off.test.ts`: the Analyzers off options, reading stored values and the value it writes.
