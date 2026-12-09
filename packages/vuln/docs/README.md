# @holtkeeper/vuln

Language-independent contracts and orchestration for vulnerability audits: what a finding is, what scanners do, how the allowlist works, and how an audit combines them. Holtkeeper reports vulnerabilities and never changes a repository to fix them; a finding's `fixedVersions` is the upgrade hint. It has no knowledge of any tool or ecosystem; implementations live in their own packages.

| Package                                                     | Implements                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [`@holtkeeper/vuln-osv`](../../vuln-osv/docs/README.md)     | `Scanner` via `osv-scanner scan`, plus the OSV API client the index uses                      |
| [`@holtkeeper/vuln-index`](../../vuln-index/docs/README.md) | `AuditReport`s for a whole fleet from dependency graphs and one OSV batch, without a checkout |

## Finding

One advisory affecting one package version in one source file:

```ts
interface Finding {
  id: string // primary id, usually GHSA or an OSV id
  aliases: string[] // CVE and other ids of the same advisory
  summary: string
  severity: 'critical' | 'high' | 'medium' | 'low' | 'unknown'
  url: string
  package: { name: string; version: string; ecosystem: string } // OSV ecosystem names
  source: string // lockfile or manifest, relative to the scanned directory
  fixedVersions: string[] // fixes applicable to this version, lowest first
}
```

## Scanner

```ts
interface Scanner {
  readonly name: string
  scan(dir: string, options?: { signal?: AbortSignal }): Promise<Finding[]>
}
```

## Allowlist

```ts
{
  id: 'GHSA-xxxx-xxxx-xxxx',   // advisory id or any alias
  reason: 'SSR-only issue',    // required
  author: 'jane',
  expires: '2026-12-31',       // last day the entry applies
  package: 'next',             // only this package
  paths: ['apps/web/**'],      // only sources matching these globs
  when: { ssr: false },        // only repositories with these traits
}
```

`applyAllowlist(findings, entries, { now, traits })` returns `active` and `ignored` findings plus `expired` entries. Expired entries hide nothing and are reported so someone renews or removes them. `allowlistSchema` validates a list of entries.

The allowlist is applied by Holtkeeper after scanning instead of being handed to the scanner, so it behaves the same with any scanner.

## runAudit

```ts
const report = await runAudit({ dir, scanner, allowlist, traits })
```

Scans once and applies the allowlist. The report lists the remaining `findings`, the `ignored` ones and `expired` entries. It never changes the project.

## JSON schemas

`findingSchema` and `auditReportSchema` validate a `Finding` and an `AuditReport` received as JSON, e.g. reports uploaded by CI and the data of `audit` analysis records.

## Adding a scanner

Implement `Scanner` and map its output to `Finding`. Nothing in this package changes.
