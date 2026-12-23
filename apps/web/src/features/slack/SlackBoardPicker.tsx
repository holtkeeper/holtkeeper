import type { JiraBoardView } from '@holtkeeper/api'
import { Check, ExternalLink, X } from 'lucide-react'
import { useMemo, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useJiraBoards } from '../../api/queries.ts'
import { SearchInput, Tag } from '../../ui/index.ts'

const boardLabel = (board: Pick<JiraBoardView, 'boardId' | 'name' | 'projectKey'>): string => {
  if (board.projectKey && !board.name.includes(`(${board.projectKey})`)) {
    return `${board.projectKey} · ${board.name}`
  }
  return board.name
}

export function SlackBoardPicker({
  selected,
  onChange,
  canWrite,
}: {
  selected: readonly number[]
  onChange: (next: number[]) => void
  canWrite: boolean
}) {
  const boardsQuery = useJiraBoards()
  const [search, setSearch] = useState('')

  const boards = boardsQuery.data?.boards ?? []
  const byId = useMemo(() => new Map(boards.map((b) => [b.boardId, b])), [boards])
  const selectedSet = useMemo(() => new Set(selected), [selected])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    const matching = q
      ? boards.filter(
          (b) =>
            b.name.toLowerCase().includes(q) ||
            (b.projectKey?.toLowerCase().includes(q) ?? false) ||
            (b.projectName?.toLowerCase().includes(q) ?? false),
        )
      : boards
    return matching.toSorted(
      (a, b) =>
        Number(selectedSet.has(b.boardId)) - Number(selectedSet.has(a.boardId)) ||
        (a.projectKey ?? a.name).localeCompare(b.projectKey ?? b.name) ||
        a.name.localeCompare(b.name),
    )
  }, [boards, search, selectedSet])

  const toggle = (boardId: number) => {
    if (selectedSet.has(boardId)) {
      onChange(selected.filter((id) => id !== boardId))
    } else {
      onChange([...selected, boardId])
    }
  }

  if (!canWrite) {
    return (
      <div className="flex flex-wrap gap-1">
        {selected.length ? (
          selected.map((id) => {
            const board = byId.get(id)
            const label = board ? boardLabel(board) : `Board #${id}`
            return board?.url ? (
              <a
                key={id}
                href={board.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-line bg-raise px-2 py-0.5 text-xs hover:text-accent"
              >
                <span>{label}</span>
                <ExternalLink className="size-3" />
              </a>
            ) : (
              <Tag key={id}>{label}</Tag>
            )
          })
        ) : (
          <span className="text-xs text-muted">No Jira boards attached.</span>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">Jira boards</span>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted">{selected.length} selected</span>
          {selected.length > 0 ? (
            <button
              type="button"
              onClick={() => onChange([])}
              className="text-xs text-muted hover:text-foreground"
            >
              Clear
            </button>
          ) : null}
        </div>
      </div>

      {selected.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((id) => {
            const board = byId.get(id)
            const label = board ? boardLabel(board) : `Board #${id}`
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-raise px-2 py-0.5 text-xs"
              >
                {board?.url ? (
                  <a
                    href={board.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 hover:text-accent hover:underline"
                  >
                    <span>{label}</span>
                    <ExternalLink className="size-3 text-dim" />
                  </a>
                ) : (
                  <span>{label}</span>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  onClick={() => onChange(selected.filter((value) => value !== id))}
                  className="rounded p-0.5 text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <X className="size-3" />
                </button>
              </span>
            )
          })}
        </div>
      ) : null}

      <SearchInput
        aria-label="Search Jira boards"
        placeholder="Search Jira boards or project keys (e.g. CORE, BCT)…"
        value={search}
        onChange={setSearch}
      />

      <div
        role="group"
        aria-label="Available Jira boards"
        className="max-h-48 overflow-y-auto rounded-xl border border-line py-1"
      >
        {boardsQuery.isPending ? (
          <p className="px-3 py-2 text-xs text-muted">Loading Jira boards…</p>
        ) : filtered.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted">
            {boardsQuery.isError
              ? messageOf(boardsQuery.error)
              : search.trim()
                ? 'No matching Jira boards'
                : 'No Jira boards synced yet'}
          </p>
        ) : (
          filtered.map((board) => {
            const isSelected = selectedSet.has(board.boardId)
            return (
              <div
                key={board.boardId}
                className={`flex w-full items-center gap-2.5 px-3 py-1.5 hover:bg-raise ${isSelected ? 'bg-raise' : ''}`}
              >
                <button
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => toggle(board.boardId)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                >
                  <span
                    aria-hidden
                    className={`flex size-4 shrink-0 items-center justify-center rounded border ${isSelected ? 'border-accent bg-accent text-white' : 'border-line bg-panel'}`}
                  >
                    {isSelected ? <Check className="size-3" /> : null}
                  </span>
                  {board.projectKey ? (
                    <Tag mono tone="info">
                      {board.projectKey}
                    </Tag>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate text-[12.5px]">{board.name}</span>
                </button>
                {board.url ? (
                  <a
                    href={board.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open ${board.projectKey ?? board.name} in Jira`}
                    className="shrink-0 rounded p-1 text-dim hover:text-foreground"
                  >
                    <ExternalLink className="size-3.5" />
                  </a>
                ) : null}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
