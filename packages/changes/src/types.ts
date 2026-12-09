import type { RepoRef } from '@holtkeeper/forge'

/** 1-based line and column of a position in a text file. */
export interface Position {
  line: number
  column: number
}

export interface Range {
  start: Position
  /** Exclusive. */
  end: Position
}

/**
 * One file operation. `replace` carries the text it expects to replace, so applying a change to a
 * file that moved on is detected instead of corrupting it.
 */
export type Edit =
  | { kind: 'replace'; file: string; range: Range; oldText: string; newText: string }
  | { kind: 'create'; file: string; newText: string }
  | { kind: 'delete'; file: string; oldText: string }

/**
 * A proposed code change someone can apply: a lint autofix, a rename to the project convention,
 * a generated test, a dependency bump. Every analysis that suggests edits uses this shape, so one
 * UI and one patch builder handle all of them.
 */
export interface CodeChange {
  /** Stable for the same suggestion across runs, so accepted or dismissed changes are recognized. */
  id: string
  title: string
  description?: string
  /** `safe` changes keep behavior (formatting, autofixes marked safe); `review` ones need a look. */
  confidence: 'safe' | 'review'
  /** Tool that proposed it, e.g. `oxlint`, `conventions`, `claude`. */
  source: string
  /**
   * Repository the edits belong to, when it is not the analyzed one — e.g. fleet-wide analyses
   * that suggest changes in many repositories. A patch of such changes has one part per target.
   */
  target?: RepoRef
  /**
   * Branch the edits apply to, when it is not the default branch — e.g. tests for code that only
   * exists in a merge request's source branch. Patches are computed against it.
   */
  base?: string
  edits: Edit[]
}

/** A file's lines in a unified-diff hunk. */
export interface DiffLine {
  kind: 'context' | 'add' | 'remove'
  text: string
}

export interface DiffHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: DiffLine[]
}

/** How a change looks per file, ready for rendering. */
export interface FileDiff {
  file: string
  status: 'modified' | 'added' | 'deleted'
  hunks: DiffHunk[]
}

/** Why a change could not be applied to the current contents. */
export interface Conflict {
  changeId: string
  file: string
  reason: string
}
