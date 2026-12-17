# @holtkeeper/approvals

APPROVALS.md: what a repository lets Holtkeeper approve on its own. The file sits at the repository root or is kept virtual in the panel (the repository's Auto-approve tab); a real file wins. This package parses and writes the file and holds the checks that need no forge or AI: blocked paths, working hours, release conditions and the hard guards. The review analyzer ([@holtkeeper/review](../../review/docs/README.md)) matches the plain-language rules with AI; the server ([apps/server](../../../apps/server/docs/README.md#auto-approve)) puts it together.

## The file

```md
---
release: true
release-conditions: [pipeline, reviewed, findings, vulnerabilities, paths]
release-hours: weekdays 09:00-17:00
timezone: Europe/Berlin
rules: true
blocked:
  - '**/CODEOWNERS'
  - .gitlab-ci.yml
  - .gitlab/**
  - '**/*.env*'
---

## Dependency updates

Approve when the MR only changes dependency versions, no major version jumps.

## Never

Anything under payments/.
```

- `release` (`true`/`on`/`yes`, `false`/`off`/`no`) approves release merge requests (develop, development or `release/*` into the default branch, or into `main`/`master` when the default branch is an integration branch) when every condition in `release-conditions` holds: `pipeline` (the head pipeline passed), `reviewed` (Holtkeeper reviewed every merge request inside), `findings` (none of them has an open finding), `vulnerabilities` (no open critical vulnerability in the newest audit; unknown fails), `paths` (no blocked path touched). `release-hours` adds a window (`weekdays` or `every day`, `HH:MM-HH:MM`, read in `timezone`, default UTC; a window past midnight wraps).
- `rules` approves reviewed merge requests that clearly match one `##` section of the body. Sections whose heading starts with "Never" forbid.
- `blocked` lists path globs that block any auto-approve. Missing: the defaults (`DEFAULT_BLOCKED_PATHS`); an empty list blocks nothing.

Missing keys keep `defaultApprovalsConfig()`: both switches off, every release condition, the default blocked paths. Unknown keys and conditions are ignored; parsing never throws.

## API

- `parseApprovalsMd(text)` → `ApprovalsConfig`; `renderApprovalsMd(config)` writes a file that reads back to the same config.
- `defaultApprovalsConfig()`, `DEFAULT_BLOCKED_PATHS`, `RELEASE_CONDITIONS`, `APPROVALS_MD`.
- `parseHours(value, timeZone?)`, `hoursText(hours)` for `WorkingHours`.
- `approvalRules(text)` → `{ heading, text, never }[]`, one per `##` section.
- `rulesProblems(text)` → what in the rules text has no effect: `empty`, `no-heading` (text outside every `##` section), `empty-section`, `only-never`. `rulesProblemText(problem)` says it in one sentence with the fix; `blockingRulesProblems(config.rules)` are the ones that refuse a save (none while the switch is off, never `only-never`).
- `SUGGESTED_HEADINGS` and `addHeading(text, heading)`, which puts a heading above the first text that has none.
- `APPROVAL_TEMPLATES` (small changes without logic, dependency updates, docs only, translations only) and `addTemplate(text, template)`, which appends a template unless a section of that heading exists.
- `blockedHits(paths, globs)` — the paths any glob matches (`Bun.Glob`, dot files included).
- `withinHours(hours, now)`.
- `checkRelease(config.release, facts, now)` → `{ ok, conditions }`: each asked condition (and `hours` when set) with whether it holds.
- `hardGuard(facts)` → the first guard that blocks (`bot-author`, `approvals-file` when a changed path is the root APPROVALS.md, so no rule approves a change to the rules, `blocked-paths`, `open-findings`) or `undefined`; `guardReason(guard, facts)` says why in one sentence. These apply whatever the file says for rule approvals; for release MRs, `blocked-paths` and `open-findings` only count when `paths` / `findings` are ticked in `release-conditions`.
