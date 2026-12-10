import type { RepoFilter } from '@holtkeeper/api'
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react'

import { periodOf } from '../lib/repo-filter.ts'
import { fleetKeyCommand, stepKey } from '../lib/repos.ts'
import { isEditableTarget } from '../lib/slash-focus.ts'
import type { SortState } from '../lib/table-sort.ts'
import { Loading } from './Feedback.tsx'
import { type LegendItem, Legend } from './Legend.tsx'
import { ListFooter } from './ListFooter.tsx'
import { Kbd } from './Misc.tsx'
import { NoActivityState, RepoFilterSwitch } from './RepoFilterSwitch.tsx'
import { type StripCell, Strip } from './Strip.tsx'
import { Table, Td, Th } from './Table.tsx'

/**
 * One column of a `FleetTable`: a header, the cell of each row, and with `sortKey` a sortable
 * header.
 *
 * @public
 */
export interface FleetColumn<T, K extends string = string> {
  id: string
  header: ReactNode
  cell: (row: T) => ReactNode
  sortKey?: K
  align?: 'left' | 'right' | 'center'
  className?: string
}

const selectedRowClass = '[&>td]:bg-raise [&>td:first-child]:shadow-[inset_2px_0_var(--fg)]'

const fromControl = (target: EventTarget | null) =>
  target instanceof Element && target.closest('a, button, input, label') !== null

/**
 * The fleet list every workspace shares: a toolbar with the repository filter ("All · My
 * activity"), the caller's filters and a legend; a summary `Strip` over the rows; and a sortable
 * table. `rows` arrive filtered and ordered (the repository filter applied); until the filter is
 * `ready` a placeholder shows, and an activity filter that keeps nothing shows `NoActivityState`.
 * With `onOpen`, J and K select the next and previous row, Enter and a click open it.
 *
 * @public
 */
export function FleetTable<T, K extends string = string>({
  label,
  rows,
  rowKey,
  columns,
  sort,
  onSort,
  repoFilter,
  strip,
  stripExtra,
  legend,
  toolbar,
  onOpen,
  empty,
  noun = { one: 'repository', many: 'repositories' },
  caption,
}: {
  /** Accessible name of the table. */
  label: string
  rows: readonly T[]
  rowKey: (row: T) => string
  columns: readonly FleetColumn<T, K>[]
  sort?: SortState<K>
  onSort?: (next: SortState<K>) => void
  /** The repository filter switch and whether what it needs has loaded. */
  repoFilter?: {
    value: RepoFilter
    onChange: (filter: RepoFilter) => void
    linked: boolean
    ready: boolean
  }
  /** Figures over the rows, e.g. per health state. */
  strip?: (shown: readonly T[]) => readonly StripCell[]
  /** Content under the strip and above the table, e.g. a breakdown bar. */
  stripExtra?: ReactNode
  legend?: readonly LegendItem[]
  /** Filter buttons and the like, after the repository filter. */
  toolbar?: ReactNode
  onOpen?: (row: T) => void
  /** Shown instead of the table when there is no row. */
  empty?: ReactNode
  /** What the rows are, for the footer. */
  noun?: { one: string; many?: string }
  /** Quiet text after "Showing N" in the footer. */
  caption?: ReactNode
}) {
  const pending = repoFilter !== undefined && !repoFilter.ready
  const period = repoFilter ? periodOf(repoFilter.value) : undefined
  const noActivity = period !== undefined && rows.length === 0
  const [selected, setSelected] = useState<string>()
  const body = useRef<HTMLTableSectionElement>(null)
  const keys = rows.map(rowKey)

  const onKey = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!onOpen) return
    const command = fleetKeyCommand({
      key: event.key,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      editable: isEditableTarget(event.target),
      inDialog: event.target instanceof Element && event.target.closest('[role="dialog"]') !== null,
    })
    if (!command || event.defaultPrevented) return
    if (command === 'open') {
      const row = rows.find((candidate) => rowKey(candidate) === selected)
      if (!row || fromControl(event.target)) return
      event.preventDefault()
      onOpen(row)
      return
    }
    const next = stepKey(keys, selected, command)
    if (next === undefined) return
    event.preventDefault()
    setSelected(next)
    body.current
      ?.querySelector(`[data-row="${CSS.escape(next)}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  })

  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => onKey(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const renderRow = (row: T) => {
    const key = rowKey(row)
    const open = onOpen
      ? {
          tabIndex: -1,
          onClick: (event: MouseEvent<HTMLTableRowElement>) => {
            setSelected(key)
            if (!fromControl(event.target)) onOpen(row)
          },
          onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => {
            if (event.target === event.currentTarget && event.key === ' ') {
              event.preventDefault()
              onOpen(row)
            }
          },
        }
      : {}
    return (
      <tr
        key={key}
        data-row={key}
        {...(key === selected ? { 'aria-current': true } : {})}
        {...open}
        className={`hover:[&>td]:bg-raise ${key === selected ? selectedRowClass : ''} ${onOpen ? 'cursor-pointer' : ''}`}
      >
        {columns.map((column) => (
          <Td
            key={column.id}
            align={column.align ?? 'left'}
            valign="top"
            {...(column.className ? { className: column.className } : {})}
          >
            {column.cell(row)}
          </Td>
        ))}
      </tr>
    )
  }

  const cells = pending ? undefined : strip?.(rows)

  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-panel">
      {repoFilter || toolbar || legend?.length ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2.5">
          {repoFilter ? (
            <RepoFilterSwitch
              value={repoFilter.value}
              onChange={repoFilter.onChange}
              linked={repoFilter.linked}
            />
          ) : null}
          {repoFilter && toolbar ? <span aria-hidden className="mx-1 h-4 w-px bg-line" /> : null}
          {toolbar}
          {legend?.length ? (
            <Legend items={legend} label="Status legend" className="ms-auto" />
          ) : null}
        </div>
      ) : null}
      {cells?.length ? <Strip cells={cells} /> : null}
      {stripExtra ? <div className="border-b border-line">{stripExtra}</div> : null}
      {pending ? (
        <div className="p-4">
          <Loading />
        </div>
      ) : noActivity && repoFilter ? (
        <div className="p-4">
          <NoActivityState period={period} onShowAll={() => repoFilter.onChange('all')} />
        </div>
      ) : rows.length === 0 && empty ? (
        <div className="p-4">{empty}</div>
      ) : (
        <Table label={label}>
          <thead>
            <tr>
              {columns.map((column) => (
                <Th
                  key={column.id}
                  align={column.align ?? 'left'}
                  {...(column.className ? { className: column.className } : {})}
                  {...(column.sortKey !== undefined && onSort
                    ? { sortKey: column.sortKey, sort: sort ?? null, onSort }
                    : {})}
                >
                  {column.header}
                </Th>
              ))}
            </tr>
          </thead>
          <tbody ref={body}>{rows.map(renderRow)}</tbody>
        </Table>
      )}
      <ListFooter
        shown={rows.length}
        total={rows.length}
        {...(noun.many ? { noun: noun.many } : {})}
        {...(caption ? { caption } : {})}
        {...(onOpen
          ? {
              hints: (
                <>
                  Navigate <Kbd>J</Kbd>
                  <Kbd>K</Kbd> · open <Kbd>↵</Kbd>
                </>
              ),
            }
          : {})}
        className="border-t border-line"
      />
    </div>
  )
}
