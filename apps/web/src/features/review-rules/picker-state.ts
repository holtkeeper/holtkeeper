import type {
  PickerFileRow,
  PickerFilesAnswer,
  PickerRepoRow,
  PickerReposAnswer,
} from '@holtkeeper/api'
import { type PageBlockId, directiveOf, directiveOfLine } from '@holtkeeper/rules'

import { plural } from '../../lib/format.ts'

/** A row of the picker's repositories column: a repository or a Holtkeeper block. */
export type PickerRepoItem =
  | { kind: 'repo'; id: string; row: PickerRepoRow; self: boolean }
  | {
      kind: 'block'
      id: string
      block: PageBlockId
      label: string
      directive: string
      onPage: boolean
    }

/** A titled group of rows in the repositories column. */
export interface PickerRepoSection {
  id: 'this' | 'used' | 'other' | 'blocks'
  label: string
  items: PickerRepoItem[]
}

/** A row of the files column, with the line it inserts. */
export interface PickerFileItem {
  id: string
  path: string
  kind: PickerFileRow['kind'] | 'page'
  detail: string
  directive: string
  onPage: boolean
  rules?: number | undefined
  appliesTo?: string | undefined
}

/** A titled group of rows in the files column. */
export interface PickerFileSection {
  id: 'rules' | 'docs'
  label: string
  items: PickerFileItem[]
}

const blocks: readonly { block: PageBlockId; label: string; words: string }[] = [
  { block: 'defaults', label: 'Holtkeeper defaults', words: 'holtkeeper defaults' },
  { block: 'image-checks', label: 'Image checks', words: 'holtkeeper image checks' },
]

/** The detail line of a repository row: its REVIEW.md, documents and how many pages include it. */
export function repoRowDetail(row: PickerRepoRow): string {
  if (row.fileMatches?.length)
    return `${plural(row.fileMatches.length, 'file')} match: ${row.fileMatches.join(', ')}`
  const parts =
    row.reviewMd === 'unknown'
      ? ['checking…']
      : row.reviewMd
        ? [`REVIEW.md · ${plural(row.rules ?? 0, 'rule')}`]
        : ['no REVIEW.md', ...(row.docs ? [plural(row.docs, 'doc')] : [])]
  if (row.includedIn)
    parts.push(`included in ${plural(row.includedIn, 'repository', 'repositories')}`)
  return parts.join(' · ')
}

const asItem = (row: PickerRepoRow, self = false): PickerRepoItem => ({
  kind: 'repo',
  id: `repo:${row.repo}`,
  row,
  self,
})

/**
 * The repositories column for a picker answer: THIS REPOSITORY, ALREADY USED BY YOUR TEAM, OTHER
 * MATCHES (with every loaded page), then the Holtkeeper blocks when the text is empty or names
 * them. Empty sections are left out; `onPage` holds the trimmed directive lines already on the page.
 */
export function pickerRepoSections(
  pages: readonly PickerReposAnswer[],
  query: string,
  onPage: ReadonlySet<string>,
): PickerRepoSection[] {
  const first = pages[0]
  const sections: PickerRepoSection[] = []
  if (first?.this)
    sections.push({ id: 'this', label: 'This repository', items: [asItem(first.this, true)] })
  if (first?.usedByTeam.length)
    sections.push({
      id: 'used',
      label: 'Already used by your team',
      items: first.usedByTeam.map((row) => asItem(row)),
    })
  const other = pages.flatMap((page) => page.other)
  if (other.length)
    sections.push({ id: 'other', label: 'Other matches', items: other.map((row) => asItem(row)) })
  const words = query.trim().replace(/^@+/, '').toLowerCase()
  const shown = blocks.filter((item) => !words || item.words.includes(words))
  if (shown.length)
    sections.push({
      id: 'blocks',
      label: 'Holtkeeper blocks',
      items: shown.map((item) => {
        const directive = directiveOf({ block: item.block })
        return {
          kind: 'block',
          id: `block:${item.block}`,
          block: item.block,
          label: item.label,
          directive,
          onPage: onPage.has(directive),
        }
      }),
    })
  return sections
}

const fileDetail = (row: PickerFileRow): string => {
  if (row.kind === 'review') return plural(row.rules ?? 0, 'rule')
  if (row.kind === 'nested-review')
    return `${plural(row.rules ?? 0, 'rule')}${row.appliesTo ? ` · for ${row.appliesTo}` : ''}`
  if (row.kind === 'context') return 'background'
  return 'doc'
}

/**
 * The files column of one repository: its rules files (REVIEW.md, nested REVIEW.md, context files,
 * then another repository's rules page) and its other documents.
 */
export function pickerFileSections(
  answer: PickerFilesAnswer,
  onPage: ReadonlySet<string>,
): PickerFileSection[] {
  const item = (row: PickerFileRow): PickerFileItem => ({
    id: `file:${row.path}`,
    path: row.path,
    kind: row.kind,
    detail: fileDetail(row),
    directive: row.directive,
    onPage: onPage.has(row.directive),
    rules: row.rules,
    appliesTo: row.appliesTo,
  })
  const rules = answer.rules.map(item)
  if (answer.page) {
    const directive = directiveOf({ kind: 'page', repo: answer.repo })
    rules.push({
      id: 'page',
      path: 'Rules page',
      kind: 'page',
      detail: `${plural(answer.page.rules, 'rule')} · kept in Holtkeeper`,
      directive,
      onPage: onPage.has(directive),
      rules: answer.page.rules,
    })
  }
  const docs = answer.docs.map(item)
  return [
    ...(rules.length
      ? [{ id: 'rules' as const, label: `Rules in ${answer.name}`, items: rules }]
      : []),
    ...(docs.length ? [{ id: 'docs' as const, label: 'Other files', items: docs }] : []),
  ]
}

/** Where the picker's keyboard focus is: the active row of each column and the open repository. */
export interface PickerState {
  column: 'repos' | 'files'
  repoIndex: number
  fileIndex: number
  /** `forge:path` of the repository whose files are shown. */
  open?: string
}

/** The picker as it opens: the first repository row active. */
export const initialPickerState: PickerState = { column: 'repos', repoIndex: 0, fileIndex: 0 }

/** What a key press asks the editor to do besides moving the focus. */
type PickerEffect = { kind: 'include'; directive: string } | { kind: 'close' }

/** A key the picker handles, with the modifiers and caret position that change its meaning. */
export interface PickerKey {
  key: string
  shift?: boolean
  /** The caret sits at the end of the search text, so → may open a repository. */
  caretAtEnd?: boolean
}

/** The result of a key press: the next state, an optional effect and whether the key was used. */
export interface PickerStep {
  state: PickerState
  effect?: PickerEffect
  handled: boolean
}

const clamp = (index: number, length: number) =>
  length ? Math.min(Math.max(index, 0), length - 1) : 0

const includeOf = (directive: string, onPage: boolean): PickerEffect | undefined =>
  onPage ? undefined : { kind: 'include', directive }

/**
 * One key press in the picker. ↑/↓ move within the active column; → (at the end of the text) or
 * Tab opens the active repository; ← or Esc in the files column goes back; Esc in the
 * repositories column closes; Enter opens a repository, includes a block or the active file;
 * Shift+Enter includes another repository's rules page. Rows already on the page are not included.
 */
export function pickerKey(
  state: PickerState,
  input: PickerKey,
  lists: { repos: readonly PickerRepoItem[]; files: readonly PickerFileItem[] },
): PickerStep {
  const { repos, files } = lists
  const repoIndex = clamp(state.repoIndex, repos.length)
  const fileIndex = clamp(state.fileIndex, files.length)
  const current = { ...state, repoIndex, fileIndex }
  const repo = repos[repoIndex]
  const open = (target: PickerRepoItem | undefined): PickerStep =>
    target?.kind === 'repo'
      ? {
          state: { ...current, column: 'files', open: target.row.repo, fileIndex: 0 },
          handled: true,
        }
      : { state: current, handled: false }
  const pageOf = (target: string, self: boolean): PickerStep => {
    if (self) return { state: current, handled: true }
    const effect = includeOf(directiveOf({ kind: 'page', repo: target }), false)
    return { state: current, handled: true, ...(effect && { effect }) }
  }
  if (input.key === 'ArrowDown' || input.key === 'ArrowUp') {
    const step = input.key === 'ArrowDown' ? 1 : -1
    return current.column === 'repos'
      ? { state: { ...current, repoIndex: clamp(repoIndex + step, repos.length) }, handled: true }
      : { state: { ...current, fileIndex: clamp(fileIndex + step, files.length) }, handled: true }
  }
  if (current.column === 'repos') {
    if (input.key === 'Tab' && !input.shift) return open(repo)
    if (input.key === 'ArrowRight' && input.caretAtEnd) return open(repo)
    if (input.key === 'Escape') return { state: current, effect: { kind: 'close' }, handled: true }
    if (input.key === 'Enter') {
      if (!repo) return { state: current, handled: true }
      if (repo.kind === 'block') {
        const effect = includeOf(repo.directive, repo.onPage)
        return { state: current, handled: true, ...(effect && { effect }) }
      }
      if (input.shift) return pageOf(repo.row.repo, repo.self)
      return open(repo)
    }
    return { state: current, handled: false }
  }
  if (input.key === 'Escape' || input.key === 'ArrowLeft' || (input.key === 'Tab' && input.shift)) {
    const { open: _, ...back } = current
    return { state: { ...back, column: 'repos' }, handled: true }
  }
  if (input.key === 'Enter') {
    if (input.shift && current.open) {
      const { open: target } = current
      return pageOf(
        target,
        repos.some((item) => item.kind === 'repo' && item.self && item.row.repo === target),
      )
    }
    const file = files[fileIndex]
    if (!file) return { state: current, handled: true }
    const effect = includeOf(file.directive, file.onPage)
    return { state: current, handled: true, ...(effect && { effect }) }
  }
  if (input.key === 'Tab') return { state: current, handled: true }
  return { state: current, handled: false }
}

/** The picker text the server matches repositories against: without a leading `@`. */
export const pickerSearchText = (query: string) => query.replace(/^@+/, '')

/**
 * Opens the repository a typed `<repo>/` jumps to once per jump target (`applied` is the last one
 * opened): going back with Esc or opening another repository afterwards sticks until the typed
 * target changes.
 */
export function pickerJump(
  current: PickerState,
  jump: string | undefined,
  applied: string | undefined,
): { state: PickerState; applied: string | undefined } {
  if (!jump || jump === applied) return { state: current, applied: jump }
  return { state: { ...current, column: 'files', open: jump, fileIndex: 0 }, applied: jump }
}

/**
 * The repository a typed `<repo>/<rest>` jumps into and the text that filters its files, when the
 * picker answer names exactly one (`jump`); `undefined` otherwise.
 */
export function jumpOf(
  query: string,
  jump: string | undefined,
): { repo: string; filter: string } | undefined {
  const slash = query.indexOf('/')
  if (!jump || slash <= 0) return undefined
  return { repo: jump, filter: query.slice(slash + 1) }
}

/** The include line typed by hand in the picker (`./path`, `forge:repo//path`, `@defaults`), if any. */
export function typedDirective(query: string): string | undefined {
  const line = `@${query.trim()}`
  return directiveOfLine(line) ? line : undefined
}
