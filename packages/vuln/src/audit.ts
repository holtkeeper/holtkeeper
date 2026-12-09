import {
  type AllowlistEntry,
  type IgnoredFinding,
  type Traits,
  applyAllowlist,
} from './allowlist.ts'
import type { Finding, Scanner } from './types.ts'

export interface AuditOptions {
  dir: string
  scanner: Scanner
  allowlist?: readonly AllowlistEntry[]
  traits?: Traits
  now?: Date
  signal?: AbortSignal
}

export interface AuditReport {
  scanner: string
  /** Findings not allowlisted. */
  findings: Finding[]
  ignored: IgnoredFinding[]
  expired: AllowlistEntry[]
}

/** Scans a project and hides allowlisted findings. It never changes the project. */
export async function runAudit(options: AuditOptions): Promise<AuditReport> {
  const { dir, scanner, allowlist = [], traits, now, signal } = options
  const scanned = applyAllowlist(await scanner.scan(dir, { signal }), allowlist, { now, traits })
  return {
    scanner: scanner.name,
    findings: scanned.active,
    ignored: scanned.ignored,
    expired: scanned.expired,
  }
}
