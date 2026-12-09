export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'unknown'

/** A resolved dependency, named the way its ecosystem names it. */
export interface PackageRef {
  name: string
  version: string
  /** OSV ecosystem name: `npm`, `Go`, `PyPI`, `Maven`, `crates.io`, ... */
  ecosystem: string
}

/** One vulnerability affecting one package version found in one source file. */
export interface Finding {
  /** Primary advisory id, usually a GHSA or OSV id. */
  id: string
  /** Other ids of the same advisory, such as CVE numbers. */
  aliases: string[]
  summary: string
  severity: Severity
  url: string
  package: PackageRef
  /** Lockfile or manifest the package was found in, relative to the scanned directory. */
  source: string
  /** Versions that fix the advisory for the affected version, lowest first. */
  fixedVersions: string[]
}

export interface ScanOptions {
  signal?: AbortSignal
}

/** Finds vulnerable dependencies in a project checkout. */
export interface Scanner {
  readonly name: string
  scan(dir: string, options?: ScanOptions): Promise<Finding[]>
}
