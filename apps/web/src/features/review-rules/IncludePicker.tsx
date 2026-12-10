import type { RepoRef } from '@holtkeeper/api'
import { repoPathOf } from '@holtkeeper/rules'
import { ChevronRight } from 'lucide-react'
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { usePickerFiles, usePickerRepos, useRulesPreview } from '../../api/queries.ts'
import { plural } from '../../lib/format.ts'
import { repoKey } from '../../lib/repo.ts'
import { previewSlice } from '../../lib/review-rules.ts'
import { useDebounced } from '../../lib/use-debounced.ts'
import { Button, Kbd, Markdown, Placeholder } from '../../ui/index.ts'
import type { PickedInfo } from './cards.tsx'
import {
  type PickerFileItem,
  type PickerRepoItem,
  type PickerState,
  initialPickerState,
  jumpOf,
  pickerFileSections,
  pickerJump,
  pickerKey,
  pickerRepoSections,
  pickerSearchText,
  repoRowDetail,
  typedDirective,
} from './picker-state.ts'

const nameOf = (repo: string) => repoPathOf(repo).split('/').at(-1) ?? repo

const rowClass = (active: boolean, disabled: boolean) =>
  `flex cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-1.5 ${
    active ? 'bg-accent-soft' : 'hover:bg-chip'
  } ${disabled ? 'opacity-50' : ''}`

function SectionLabel({ children }: { children: string }) {
  return (
    <li
      role="presentation"
      className="px-2.5 pt-2.5 pb-1 text-[10.5px] font-semibold tracking-wider text-dim uppercase"
    >
      {children}
    </li>
  )
}

function Chip({
  pressed,
  onPress,
  children,
}: {
  pressed: boolean
  onPress: () => void
  children: string
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      className={`h-6 rounded-full border px-2.5 text-[11.5px] ${
        pressed
          ? 'border-accent bg-accent-soft text-accent-soft-foreground'
          : 'border-line text-muted hover:text-foreground'
      }`}
    >
      {children}
    </button>
  )
}

function FilePreview({
  repo,
  file,
  owner,
}: {
  repo: RepoRef
  file: PickerFileItem
  owner: string
}) {
  const include = useDebounced(file.directive, 300)
  const preview = useRulesPreview(repo, include)
  const data = preview.data
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-auto border-t border-line px-3 py-2">
      <p className="text-[11px] text-dim">
        Preview · {owner} / {file.path}
        {data?.ref ? `, ${data.ref.length === 40 ? data.ref.slice(0, 8) : data.ref}` : ''}
      </p>
      {preview.isPending ? (
        <Placeholder className="h-16" />
      ) : preview.isError ? (
        <p className="text-xs text-danger">
          Could not load the preview: {messageOf(preview.error)}
        </p>
      ) : data && data.status === 'ok' && data.text.trim() ? (
        (() => {
          const { shown, moreRules } = previewSlice(data.text, 12)
          return (
            <>
              <Markdown text={shown} className="text-[12px]" />
              {moreRules ? (
                <p className="text-[11px] text-dim">+ {plural(moreRules, 'more rule')}</p>
              ) : null}
            </>
          )
        })()
      ) : (
        <p className="text-xs text-muted">Nothing to preview.</p>
      )}
    </div>
  )
}

/**
 * The `@` include picker: repositories on the left (this repository, the ones other pages already
 * include, other matches and Holtkeeper blocks; filtered by the typed text and the Has REVIEW.md,
 * group and Recent chips), the files of the open repository on the right with a preview of the
 * active one. Keyboard: ↑/↓ move, → or Tab opens a repository, Enter includes, Shift+Enter
 * includes another repository's rules page, Esc goes back and then closes; `<repo>/` jumps in.
 * Focus stays in the search field; the active row is announced through `aria-activedescendant`.
 */
export function IncludePicker({
  repo,
  top,
  onPage,
  onInclude,
  onClose,
}: {
  repo: RepoRef
  top: number
  onPage: ReadonlySet<string>
  onInclude: (directive: string, picked?: PickedInfo) => void
  onClose: () => void
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const self = repoKey(repo)
  const topGroup = repo.path.split('/')[0] ?? ''
  const [query, setQuery] = useState('')
  const [hasReviewMd, setHasReviewMd] = useState(true)
  const [group, setGroup] = useState<string | undefined>(undefined)
  const [recent, setRecent] = useState(false)
  const [state, setState] = useState<PickerState>(initialPickerState)
  const search = pickerSearchText(query)
  const q = useDebounced(search, 200)
  const repos = usePickerRepos(repo, { q, hasReviewMd, group, recent }, true)
  const pages = repos.data?.pages ?? []
  const first = pages[0]
  const jump = jumpOf(search, first?.jump)
  const jumpRepo = jump?.repo
  const appliedJump = useRef<string | undefined>(undefined)
  const fileFilter = jump && jump.repo === state.open ? jump.filter : ''
  const files = usePickerFiles(repo, state.open, useDebounced(fileFilter, 200))
  const repoSections = pickerRepoSections(pages, query, onPage)
  const repoItems = repoSections.flatMap((section) => section.items)
  const fileSections =
    files.data && files.data.repo === state.open ? pickerFileSections(files.data, onPage) : []
  const fileItems = fileSections.flatMap((section) => section.items)
  const activeRepo = repoItems[Math.min(state.repoIndex, Math.max(repoItems.length - 1, 0))]
  const activeFile = fileItems[Math.min(state.fileIndex, Math.max(fileItems.length - 1, 0))]
  const openName = state.open ? nameOf(state.open) : undefined
  const openRow = repoItems.find(
    (item): item is Extract<PickerRepoItem, { kind: 'repo' }> =>
      item.kind === 'repo' && item.row.repo === state.open,
  )

  useEffect(() => {
    const applied = appliedJump.current
    appliedJump.current = jumpRepo
    setState((current) => pickerJump(current, jumpRepo, applied).state)
  }, [jumpRepo])

  useEffect(() => {
    const away = (event: MouseEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) onClose()
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [onClose])

  const pickedOf = (file: PickerFileItem): PickedInfo => ({
    rules: file.rules,
    appliesTo: file.appliesTo,
    group: openRow?.row.group.replaceAll('/', ' / '),
  })
  const includeFile = (file: PickerFileItem) => {
    if (!file.onPage) onInclude(file.directive, pickedOf(file))
  }
  const pressRepo = (item: PickerRepoItem, index: number) => {
    if (item.kind === 'block') {
      if (!item.onPage) onInclude(item.directive)
      return
    }
    setState((current) => ({
      ...current,
      repoIndex: index,
      column: 'files',
      open: item.row.repo,
      fileIndex: 0,
    }))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && state.column === 'repos' && !event.shiftKey) {
      const typed = typedDirective(query)
      if (typed) {
        event.preventDefault()
        onInclude(typed)
        return
      }
    }
    const input = event.currentTarget
    const step = pickerKey(
      state,
      {
        key: event.key,
        shift: event.shiftKey,
        caretAtEnd: input.selectionStart === input.value.length,
      },
      { repos: repoItems, files: fileItems },
    )
    if (!step.handled) return
    event.preventDefault()
    setState(step.state)
    const { effect } = step
    if (effect?.kind === 'close') onClose()
    if (effect?.kind === 'include') {
      const file = fileItems.find((item) => item.directive === effect.directive)
      onInclude(effect.directive, file && pickedOf(file))
    }
  }

  const total = first?.total ?? 0
  const matching = first?.matching ?? 0
  const status =
    state.column === 'files' && openName
      ? `${openName} opened, ${plural(fileItems.length, 'file')}`
      : `${matching} of ${plural(total, 'repository', 'repositories')}`
  const activeId =
    state.column === 'repos'
      ? activeRepo && `${id}-repo-${repoItems.indexOf(activeRepo)}`
      : activeFile && `${id}-file-${fileItems.indexOf(activeFile)}`
  let repoIndex = -1
  let fileIndex = -1

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label="Include a file"
      style={{ top }}
      className="absolute right-3 left-3 z-30 flex max-w-[820px] flex-col overflow-hidden rounded-xl border border-line-strong bg-panel shadow-2xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
        <nav aria-label="Where" className="flex items-center gap-1 text-xs">
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setState((current) => ({ ...current, column: 'repos' }))}
            className={
              state.column === 'files' ? 'text-muted hover:text-foreground' : 'font-medium'
            }
          >
            All repositories
          </button>
          {state.column === 'files' && openName ? (
            <>
              <ChevronRight aria-hidden className="size-3 text-dim" />
              <span className="font-medium">{openName}</span>
            </>
          ) : null}
        </nav>
        <span className="text-[11.5px] text-muted">
          {query ? `matching “${query}” · ` : ''}
          {matching} of {plural(total, 'repository', 'repositories')}
          {first?.unchecked ? ` · ${first.unchecked} not checked yet` : ''}
        </span>
      </div>
      <div className="border-b border-line px-3 py-2">
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Search repositories and files"
          aria-controls={`${id}-repos ${id}-files`}
          aria-activedescendant={activeId}
          placeholder="Repository or file; @defaults for a Holtkeeper block"
          spellCheck={false}
          className="h-8 w-full rounded-[7px] border border-line bg-raise px-2.5 text-[13px] outline-none focus:border-accent"
        />
      </div>
      <div className="grid h-[340px] grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="flex min-h-0 flex-col border-r border-line">
          <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2 pb-1">
            <Chip pressed={hasReviewMd} onPress={() => setHasReviewMd(!hasReviewMd)}>
              Has REVIEW.md
            </Chip>
            {topGroup ? (
              <Chip
                pressed={group === topGroup}
                onPress={() => setGroup(group === topGroup ? undefined : topGroup)}
              >
                {topGroup}
              </Chip>
            ) : null}
            <Chip pressed={recent} onPress={() => setRecent(!recent)}>
              Recent
            </Chip>
            {first && first.groups.length > 1 ? (
              <select
                aria-label="Group"
                value={group ?? ''}
                onChange={(event) => setGroup(event.target.value || undefined)}
                className="h-6 rounded-full border border-line bg-panel px-2 text-[11.5px] text-muted"
              >
                <option value="">Groups…</option>
                {first.groups.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.id} ({item.count})
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <ul
            id={`${id}-repos`}
            role="listbox"
            aria-label="Repositories"
            className="min-h-0 flex-1 overflow-auto px-1.5 pb-2"
          >
            {repos.isPending ? (
              <li role="presentation" className="p-2">
                <Placeholder className="h-24" />
              </li>
            ) : null}
            {repoSections.map((section) => (
              <SectionGroup key={section.id} label={section.label}>
                {section.items.map((item) => {
                  repoIndex++
                  const index = repoIndex
                  const active = state.column === 'repos' && activeRepo === item
                  const disabled = item.kind === 'block' && item.onPage
                  return (
                    <li
                      key={item.id}
                      id={`${id}-repo-${index}`}
                      role="option"
                      aria-selected={
                        active || (item.kind === 'repo' && item.row.repo === state.open)
                      }
                      aria-disabled={disabled}
                      tabIndex={-1}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => pressRepo(item, index)}
                      onKeyDown={(event) => event.key === 'Enter' && pressRepo(item, index)}
                      className={rowClass(
                        active || (item.kind === 'repo' && item.row.repo === state.open),
                        disabled,
                      )}
                    >
                      {item.kind === 'block' ? (
                        <>
                          <span className="text-[13px] font-medium">{item.label}</span>
                          <span className="text-[11.5px] text-muted">
                            {item.onPage ? 'already on the page' : 'Holtkeeper block'}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="flex items-center gap-2">
                            <span className="text-[13px] font-medium">{item.row.name}</span>
                            <span className="truncate text-[11.5px] text-dim">
                              {item.row.group.replaceAll('/', ' / ')}
                            </span>
                            {item.row.repo === state.open ? (
                              <ChevronRight aria-hidden className="ml-auto size-3.5 text-muted" />
                            ) : null}
                          </span>
                          <span
                            className={`text-[11.5px] ${item.row.reviewMd === false && !item.row.fileMatches ? 'text-dim' : 'text-muted'}`}
                          >
                            {repoRowDetail(item.row)}
                          </span>
                        </>
                      )}
                    </li>
                  )
                })}
                {section.id === 'other' && repos.hasNextPage ? (
                  <li role="presentation" className="px-2 pt-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      isPending={repos.isFetchingNextPage}
                      onPress={() => void repos.fetchNextPage()}
                    >
                      Load more
                    </Button>
                  </li>
                ) : null}
              </SectionGroup>
            ))}
            {repos.isError ? (
              <li role="presentation" className="flex flex-col gap-1.5 px-2.5 py-3 text-xs">
                <span className="text-danger">
                  Could not load repositories: {messageOf(repos.error)}
                </span>
                <Button size="sm" variant="ghost" onPress={() => void repos.refetch()}>
                  Try again
                </Button>
              </li>
            ) : !repos.isPending && !repoItems.length ? (
              <li role="presentation" className="px-2.5 py-3 text-xs text-muted">
                No repository matches.
                {hasReviewMd ? ' Turn off Has REVIEW.md to see the rest.' : ''}
              </li>
            ) : null}
          </ul>
        </div>
        <div className="flex min-h-0 flex-col">
          <ul
            id={`${id}-files`}
            role="listbox"
            aria-label={openName ? `Files in ${openName}` : 'Files'}
            className="min-h-0 flex-1 overflow-auto px-1.5 pb-2"
          >
            {!state.open ? (
              <li role="presentation" className="px-2.5 py-3 text-xs text-muted">
                Open a repository with → or Tab to see its rules files and documents.
              </li>
            ) : files.isPending ? (
              <li role="presentation" className="p-2">
                <Placeholder className="h-24" />
              </li>
            ) : files.isError ? (
              <li role="presentation" className="flex flex-col gap-1.5 px-2.5 py-3 text-xs">
                <span className="text-danger">
                  Could not load the files: {messageOf(files.error)}
                </span>
                <Button size="sm" variant="ghost" onPress={() => void files.refetch()}>
                  Try again
                </Button>
              </li>
            ) : !fileItems.length ? (
              <li role="presentation" className="px-2.5 py-3 text-xs text-muted">
                No rules files or documents found{fileFilter ? ` matching “${fileFilter}”` : ''}.
              </li>
            ) : null}
            {fileSections.map((section) => (
              <SectionGroup key={section.id} label={section.label}>
                {section.items.map((item) => {
                  fileIndex++
                  const index = fileIndex
                  const active = state.column === 'files' && activeFile === item
                  return (
                    <li
                      key={item.id}
                      id={`${id}-file-${index}`}
                      role="option"
                      aria-selected={active}
                      aria-disabled={item.onPage}
                      tabIndex={-1}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => includeFile(item)}
                      onKeyDown={(event) => event.key === 'Enter' && includeFile(item)}
                      onMouseEnter={() =>
                        setState((current) => ({ ...current, column: 'files', fileIndex: index }))
                      }
                      className={rowClass(active, item.onPage)}
                    >
                      <span className="mono truncate text-[12.5px]">{item.path}</span>
                      <span className="text-[11.5px] text-muted">
                        {item.onPage ? `${item.detail} · already on the page` : item.detail}
                      </span>
                    </li>
                  )
                })}
              </SectionGroup>
            ))}
          </ul>
          {state.column === 'files' && activeFile && openName ? (
            <FilePreview
              repo={repo}
              file={activeFile}
              owner={state.open === self ? 'this repository' : openName}
            />
          ) : null}
        </div>
      </div>
      <p className="border-t border-line px-3 py-1.5 text-[11px] text-dim">
        Type to filter repositories · <Kbd>→</Kbd> or <Kbd>Tab</Kbd> opens a repository ·{' '}
        <Kbd>Enter</Kbd> includes · <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> includes its rules page ·{' '}
        <span className="mono">@repo/</span> jumps straight in · <Kbd>Esc</Kbd> goes back
      </p>
      <span aria-live="polite" className="sr-only">
        {status}
      </span>
    </div>
  )
}

function SectionGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li role="presentation">
      <ul role="group" aria-label={label}>
        <SectionLabel>{label}</SectionLabel>
        {children}
      </ul>
    </li>
  )
}
