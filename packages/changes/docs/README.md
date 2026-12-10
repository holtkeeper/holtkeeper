# @holtkeeper/changes

Suggested code changes people can apply themselves: renames to the project's conventions, generated files, review suggestions. Every analysis that proposes edits uses `CodeChange`, so one UI and one patch builder serve all of them. Holtkeeper never commits or opens merge requests: suggestions become a patch for `git apply`.

## Model

```ts
interface CodeChange {
  id: string // stable across runs for the same suggestion
  title: string
  description?: string
  confidence: 'safe' | 'review'
  source: string // 'oxlint', 'conventions', 'claude', ...
  target?: RepoRef // repository of the edits, when not the analyzed one
  base?: string // branch the edits apply to, when not the default branch
  edits: Edit[]
}

type Edit =
  | { kind: 'replace'; file; range: { start; end }; oldText; newText } // 1-based line/column, end exclusive
  | { kind: 'create'; file; newText }
  | { kind: 'delete'; file; oldText }
```

Edits carry the text they expect to replace. Applying a suggestion to a file that changed since the analysis is detected as a conflict instead of corrupting the file.

## Applying

| Function                                     | Does                                                                                                                                                              |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planChanges(changes, files)`                | Computes new contents through any `FileAccess` (`read(file)`); applies what applies cleanly, reports the rest as `conflicts`. Nothing is written.                 |
| `unifiedDiff(files)`                         | A patch for `git apply` from before/after contents.                                                                                                               |
| `changeDiff(change)`                         | Per-file hunks from the change's own snippets, for rendering without repository access.                                                                           |
| `textDiff(file, before, after, context = 3)` | A `FileDiff` between two versions of one text (status `added`, `deleted` or `modified`); equal texts give no hunks. The Rules tab shows REVIEW.md drafts with it. |
| `applyReplacements`, `offsetOf`              | Text helpers: apply `replace` edits to one file, offset of a 1-based position.                                                                                    |

The server exposes this as `POST /api/analyses/:id/changes { ids }`, which answers `{ applied, conflicts, patch }`. Changes are grouped by `target` and `base`; each group's patch is computed against `base` (default: the default branch) from files read through the forge.
