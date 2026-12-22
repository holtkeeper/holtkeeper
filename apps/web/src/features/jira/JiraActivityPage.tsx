import type { JiraQaDeliveryRecord, JiraQaDeliveryStatus } from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { ExternalLink, History } from 'lucide-react'
import { useState } from 'react'

import { useJiraBoards, useJiraDeliveries } from '../../api/queries.ts'
import { formatDateTime, formatRelative } from '../../lib/format.ts'
import {
  EmptyState,
  ErrorState,
  ListFooter,
  Page,
  Placeholder,
  Segmented,
  Table,
  Tag,
  Td,
  Th,
  Tr,
} from '../../ui/index.ts'

type StatusFilter = 'all' | JiraQaDeliveryStatus

const statusTones: Record<
  JiraQaDeliveryRecord['status'],
  'success' | 'warning' | 'danger' | 'info' | 'default'
> = {
  posted: 'success',
  skipped: 'default',
  pending: 'info',
  processing: 'warning',
  failed: 'danger',
}

export function JiraActivityPage() {
  const [status, setStatus] = useState<StatusFilter>('all')
  const [query, setQuery] = useState('')
  const deliveriesQuery = useJiraDeliveries(
    status === 'all' ? { limit: 100 } : { status, limit: 100 },
  )
  const boardsQuery = useJiraBoards()

  const boardNames = new Map((boardsQuery.data?.boards ?? []).map((b) => [b.boardId, b.name]))

  const deliveries = deliveriesQuery.data?.deliveries ?? []
  const filtered = deliveries.filter((item) => {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
      item.issueKey.toLowerCase().includes(q) ||
      (item.issueTitle?.toLowerCase().includes(q) ?? false) ||
      item.repos.some((r) => r.toLowerCase().includes(q)) ||
      (boardNames.get(item.boardId)?.toLowerCase().includes(q) ?? false)
    )
  })

  return (
    <Page
      crumbs={[{ label: 'Jira', link: { to: '/jira' } }, { label: 'Activity' }]}
      search={{
        value: query,
        onChange: setQuery,
        'aria-label': 'Filter Jira deliveries',
        placeholder: 'Find by issue key, title, repository or board',
      }}
      filters={
        <Segmented
          aria-label="Delivery status"
          size="sm"
          options={[
            { id: 'all', label: 'All' },
            { id: 'posted', label: 'Posted' },
            { id: 'skipped', label: 'Skipped' },
            { id: 'pending', label: 'Pending' },
            { id: 'failed', label: 'Failed' },
          ]}
          value={status}
          onChange={setStatus}
        />
      }
    >
      {deliveriesQuery.isPending ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((i) => (
            <Placeholder key={i} className="h-10" />
          ))}
        </div>
      ) : deliveriesQuery.isError ? (
        <ErrorState error={deliveriesQuery.error} />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-panel">
          {filtered.length === 0 ? (
            <EmptyState
              icon={<History />}
              title={query || status !== 'all' ? 'No matching deliveries' : 'No Jira activity yet'}
              description="Transitions into Testing on active boards appear here with their round, repositories and comment link."
            />
          ) : (
            <Table label="Jira QA deliveries">
              <thead>
                <tr>
                  <Th>Issue</Th>
                  <Th>Board</Th>
                  <Th>Round & status</Th>
                  <Th>Repositories</Th>
                  <Th>Via</Th>
                  <Th>When</Th>
                  <Th align="right">Links</Th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <Tr key={item.id}>
                    <Td>
                      <div className="flex min-w-0 flex-col">
                        <Link
                          to="/releases/qa/$key"
                          params={{ key: item.issueKey }}
                          className="mono text-[13px] font-semibold hover:underline"
                        >
                          {item.issueKey}
                        </Link>
                        <span className="truncate text-xs text-muted">
                          {item.issueTitle ?? item.transitionStatus}
                        </span>
                      </div>
                    </Td>
                    <Td className="whitespace-nowrap text-xs text-muted">
                      {item.boardId !== 0 ? (
                        <Link
                          to="/jira"
                          search={{ board: item.boardId }}
                          className="hover:text-foreground hover:underline"
                        >
                          {boardNames.get(item.boardId) ?? `#${item.boardId}`}
                        </Link>
                      ) : (
                        'Manual'
                      )}
                    </Td>
                    <Td>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Tag tone={statusTones[item.status]} dot>
                          {item.status}
                        </Tag>
                        {item.round ? (
                          <Tag tone={item.round >= 2 ? 'info' : 'default'}>
                            {item.round >= 2 ? `Round ${item.round} Δ` : 'Round 1'}
                          </Tag>
                        ) : null}
                        {item.skipReason ? (
                          <span className="text-xs text-dim">{item.skipReason}</span>
                        ) : null}
                        {item.error ? (
                          <span
                            className="max-w-52 truncate text-xs text-danger"
                            title={item.error}
                          >
                            {item.error}
                          </span>
                        ) : null}
                      </div>
                    </Td>
                    <Td>
                      {item.repos.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {item.repos.slice(0, 2).map((r) => (
                            <Tag key={r} mono>
                              {r.slice(r.indexOf(':') + 1)}
                            </Tag>
                          ))}
                          {item.repos.length > 2 ? (
                            <span className="text-xs text-dim">+{item.repos.length - 2}</span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-xs text-dim">—</span>
                      )}
                    </Td>
                    <Td className="whitespace-nowrap text-xs text-muted">
                      <span className="capitalize">{item.via}</span>
                      {item.costUsd !== undefined ? (
                        <span className="mono text-dim"> · ${item.costUsd.toFixed(3)}</span>
                      ) : null}
                    </Td>
                    <Td className="whitespace-nowrap text-xs text-muted">
                      <span title={formatDateTime(item.createdAt)}>
                        {formatRelative(item.createdAt)}
                      </span>
                    </Td>
                    <Td align="right">
                      {item.commentUrl ? (
                        <a
                          href={item.commentUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-muted hover:text-foreground"
                        >
                          Comment <ExternalLink className="size-3" />
                        </a>
                      ) : item.issueUrl ? (
                        <a
                          href={item.issueUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-muted hover:text-foreground"
                        >
                          Jira <ExternalLink className="size-3" />
                        </a>
                      ) : (
                        <span className="text-xs text-dim">—</span>
                      )}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
          {deliveries.length > 0 ? (
            <ListFooter
              className="border-t border-line"
              shown={filtered.length}
              total={deliveries.length}
              noun="deliveries"
            />
          ) : null}
        </div>
      )}
    </Page>
  )
}
