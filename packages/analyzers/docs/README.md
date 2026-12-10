# @holtkeeper/analyzers

The registry of analyzers Holtkeeper ships. The server's job engine runs them; each implements the `Analyzer` contract of [@holtkeeper/analyzer](../../analyzer/docs/README.md).

```ts
import { builtinAnalyzers } from '@holtkeeper/analyzers'
```

| Kind            | Scope | What it produces                                                          |
| --------------- | ----- | ------------------------------------------------------------------------- |
| `depgraph`      | repo  | dependency graph (JavaScript, Go): cycles, duplicate versions, statistics |
| `api-surface`   | repo  | public API of every package per version, for agents and semver checks     |
| `licenses`      | repo  | third-party licenses judged against allow and deny lists                  |
| `stack`         | fleet | runtimes, images and tools with end of life, and the fleet's conventions  |
| `branches`      | repo  | branches to clean up: merged, closed unmerged or stale, per author        |
| `i18n`          | repo  | translation gaps per locale                                               |
| `review`        | repo  | AI review of a merge request                                              |
| `rule-miner`    | repo  | learnings mined from merged merge requests' review comments               |
| `tracker`       | fleet | declared entities tracked across repositories and documents               |
| `audit`         | repo  | vulnerability audit with osv-scanner (data is an `AuditReport`)           |
| `upgrade-check` | repo  | AI check of what breaks when upgrading from one version to another        |

`rule-miner` ([@holtkeeper/rule-miner](../../rule-miner/docs/README.md), whose registry copy has no store) and `review` need server state; the server replaces these registry copies with ones built on its store. The server also replaces `upgrade-check` ([@holtkeeper/upgrade-check](../../upgrade-check/docs/README.md)) with a copy that hands the agents the range's public API and dependency changes; it is queued only by `POST /api/releases/compare/check`, never by schedules, triggers or freshness.

`reviewChecks()` returns the checks the review analyzer runs on changed lines: `secrets`.

## audit

It only reports: it never changes the checkout, and a finding's fixed versions are the upgrade hint. Options: `allowlist` (entries of [@holtkeeper/vuln](../../vuln/docs/README.md#allowlist)) and `traits` for conditional entries. Commands go through the job's runner, so they run in the job's sandbox. `auditAnalysis` renders the report with counts per severity and a findings table. The newest audit record of each repository is its current security state. Its `metrics` (`auditMetrics`) store `AuditMetrics`: active advisories (`findings`) and their counts per severity (`severities`, every severity present), allowlisted (`ignored`), expired allowlist entries (`expired`), every active and allowlisted finding as `AuditFindingMetric` (`advisories`: advisory, aliases, summary, severity, package, ecosystem, version, source, fixed versions, and `allowlisted: { until? }` for those the allowlist hid) and `firstSeen`, when each finding was first reported on this line of history, keyed by `auditFindingKey` (advisory, ecosystem and package; not version or source). `firstSeen` carries a key over from the previous record's metrics and otherwise uses the record's `createdAt` from the metrics context; records stored before it existed have none, and a key is missing when no time is known. Fleet tables (the server's `GET /api/audits/findings`) read only these metrics, never the report.

The analyzer declares no `refresh`: freshness never queues it. For npm and Go the server's [vulnerability index](../../../apps/server/docs/README.md#vulnerability-index) writes `audit` records without a checkout; this analyzer runs on demand and on schedules people create.
