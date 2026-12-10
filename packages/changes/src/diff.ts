import { structuredPatch } from 'diff'

import type { CodeChange, DiffHunk, FileDiff } from './types.ts'

function hunksBetween(file: string, before: string, after: string, context: number): DiffHunk[] {
  return structuredPatch(file, file, before, after, '', '', { context }).hunks.map((hunk) => ({
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    lines: hunk.lines
      .filter((line) => !line.startsWith('\\'))
      .map((line) => ({
        kind: line.startsWith('+')
          ? ('add' as const)
          : line.startsWith('-')
            ? ('remove' as const)
            : ('context' as const),
        text: line.slice(1),
      })),
  }))
}

/**
 * Per-file diffs of a change, from its own `oldText`/`newText` — no repository access needed, so
 * reports can show suggestions long after the analysis ran. Hunks of `replace` edits show the
 * replaced snippet, with line numbers shifted to where it sits in the file.
 */
export function changeDiff(change: CodeChange, context = 2): FileDiff[] {
  const diffs = new Map<string, FileDiff>()
  for (const edit of change.edits) {
    const entry =
      diffs.get(edit.file) ??
      ({
        file: edit.file,
        status: edit.kind === 'create' ? 'added' : edit.kind === 'delete' ? 'deleted' : 'modified',
        hunks: [],
      } satisfies FileDiff)
    diffs.set(edit.file, entry)

    if (edit.kind === 'create')
      entry.hunks.push(...hunksBetween(edit.file, '', edit.newText, context))
    else if (edit.kind === 'delete')
      entry.hunks.push(...hunksBetween(edit.file, edit.oldText, '', context))
    else {
      const shift = edit.range.start.line - 1
      for (const hunk of hunksBetween(edit.file, edit.oldText, edit.newText, context)) {
        entry.hunks.push({
          ...hunk,
          oldStart: hunk.oldStart + shift,
          newStart: hunk.newStart + shift,
        })
      }
    }
  }
  return [...diffs.values()]
}

/**
 * The diff between two versions of one text file, with `context` unchanged lines around each
 * hunk; equal texts give no hunks.
 */
export function textDiff(file: string, before: string, after: string, context = 3): FileDiff {
  return {
    file,
    status: before ? (after ? 'modified' : 'deleted') : after ? 'added' : 'modified',
    hunks: before === after ? [] : hunksBetween(file, before, after, context),
  }
}

/** One file of `unifiedDiff`: text before and after. */
export interface DiffInput {
  file: string
  before: string | undefined
  after: string | undefined
}

/** A unified diff of several changes for `git apply`, built from the files' current contents. */
export function unifiedDiff(files: DiffInput[]): string {
  if (!files.length) return ''
  return files
    .map(({ file, before, after }) => {
      const hunks = hunksBetween(file, before ?? '', after ?? '', 3)
      const header = [
        `diff --git a/${file} b/${file}`,
        ...(before === undefined
          ? ['new file mode 100644']
          : after === undefined
            ? ['deleted file mode 100644']
            : []),
        `--- ${before === undefined ? '/dev/null' : `a/${file}`}`,
        `+++ ${after === undefined ? '/dev/null' : `b/${file}`}`,
      ]
      const body = hunks.flatMap((hunk) => [
        `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
        ...hunk.lines.map(
          (line) => `${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}${line.text}`,
        ),
      ])
      return [...header, ...body].join('\n')
    })
    .join('\n')
    .concat('\n')
}
