import type { SlackOpsChannelView } from '@holtkeeper/api'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { BookText, Hash, Lock, MessagesSquare, PanelRight, RefreshCw } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useJiraBoards,
  useMe,
  useRefreshSlackOpsChannels,
  useSlackOpsChannels,
  useSlackOpsOverview,
  useSyncSlackOpsKnowledge,
  useUpdateSlackOpsChannel,
} from '../../api/queries.ts'
import { canGlobal } from '../../lib/access.ts'
import {
  Button,
  EmptyState,
  ErrorState,
  LinkButton,
  ListFooter,
  Page,
  Placeholder,
  Segmented,
  Strip,
  Switch,
  Table,
  Tag,
  Td,
  Th,
  Tr,
  notify,
} from '../../ui/index.ts'
import { PlaybookTemplatesDialog } from './PlaybookTemplatesDialog.tsx'
import { SlackChannelSheet } from './SlackChannelSheet.tsx'

export function SlackChannelsPage() {
  const search = useSearch({ from: '/app/slack' })
  const navigate = useNavigate()
  const me = useMe()
  const overview = useSlackOpsOverview()
  const channelsQuery = useSlackOpsChannels()
  const boardsQuery = useJiraBoards()
  const refresh = useRefreshSlackOpsChannels()
  const syncKnowledge = useSyncSlackOpsKnowledge()
  const update = useUpdateSlackOpsChannel()

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'active'>('all')
  const [templatesOpen, setTemplatesOpen] = useState(false)

  const isAdmin = canGlobal(me.data?.principal, 'settings:read')
  const canWrite = canGlobal(me.data?.principal, 'settings:write')
  const channels = channelsQuery.data?.channels ?? []
  const boardsById = new Map((boardsQuery.data?.boards ?? []).map((b) => [b.boardId, b]))
  const filtered = channels
    .filter((ch) => {
      if (filter === 'active' && !ch.enabled) return false
      const q = query.trim().toLowerCase()
      if (!q) return true
      return (
        ch.name.toLowerCase().includes(q) ||
        ch.channelId.toLowerCase().includes(q) ||
        (ch.scope.repos ?? []).some((repo) => repo.toLowerCase().includes(q)) ||
        (ch.boardIds ?? []).some((id) => {
          const b = boardsById.get(id)
          return (
            (b?.projectKey?.toLowerCase().includes(q) ?? false) ||
            (b?.name.toLowerCase().includes(q) ?? false)
          )
        })
      )
    })
    .toSorted(
      (a, b) =>
        Number(b.enabled) - Number(a.enabled) ||
        b.activeWatchers - a.activeWatchers ||
        a.name.localeCompare(b.name),
    )

  const openChannelId = search.channel
  const openIndex =
    openChannelId === undefined ? -1 : filtered.findIndex((c) => c.channelId === openChannelId)
  const selectedSummary =
    openChannelId === undefined ? undefined : channels.find((c) => c.channelId === openChannelId)

  const selectChannel = (channelId: string | undefined) => {
    void navigate({ to: '/slack', search: channelId ? { channel: channelId } : {} })
  }

  const toggleActive = (row: SlackOpsChannelView, next: boolean) => {
    update.mutate(
      { channelId: row.channelId, input: { enabled: next } },
      {
        onSuccess: () => {
          notify.success(next ? `Enabled #${row.name}` : `Disabled #${row.name}`)
          if (next && !row.scope.all && !(row.scope.repos?.length ?? 0)) {
            selectChannel(row.channelId)
          }
        },
        onError: (err) => notify.error('Could not update channel', messageOf(err)),
      },
    )
  }

  const ov = overview.data

  return (
    <Page
      crumbs={[{ label: 'Slack' }]}
      search={{
        value: query,
        onChange: setQuery,
        'aria-label': 'Find a Slack channel',
        placeholder: 'Find a channel name, ID or repository',
      }}
      filters={
        <Segmented
          aria-label="Channel status filter"
          size="sm"
          options={[
            { id: 'all', label: 'All channels' },
            { id: 'active', label: 'Active only' },
          ]}
          value={filter}
          onChange={setFilter}
        />
      }
      actions={
        ov?.configured ? (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onPress={() => setTemplatesOpen(true)}>
              <BookText className="size-3.5" />
              Playbook templates
            </Button>
            {canWrite ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  isPending={syncKnowledge.isPending}
                  onPress={() =>
                    syncKnowledge.mutate(undefined, {
                      onSuccess: (res) =>
                        notify.success(
                          `Indexed ${res.jiraIssues} Jira issue(s) and ${res.confluencePages} Confluence page(s)`,
                        ),
                      onError: (err) => notify.error('Knowledge sync failed', messageOf(err)),
                    })
                  }
                >
                  <RefreshCw className="size-3.5" />
                  Sync knowledge
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  isPending={refresh.isPending}
                  onPress={() =>
                    refresh.mutate(undefined, {
                      onSuccess: (res) =>
                        notify.success(`Synced ${res.channels.length} Slack channel(s)`),
                      onError: (err) => notify.error('Sync failed', messageOf(err)),
                    })
                  }
                >
                  <RefreshCw className="size-3.5" />
                  Refresh channels
                </Button>
              </>
            ) : null}
          </div>
        ) : undefined
      }
    >
      {overview.isPending || channelsQuery.isPending ? (
        <div className="flex flex-col gap-3">
          <Placeholder className="h-16" />
          <Placeholder className="h-64" />
        </div>
      ) : overview.isError ? (
        <ErrorState error={overview.error} />
      ) : channelsQuery.isError ? (
        <ErrorState error={channelsQuery.error} />
      ) : !ov?.configured ? (
        <div className="overflow-hidden rounded-xl border border-line bg-panel">
          <EmptyState
            icon={<MessagesSquare />}
            title="Connect Slack first"
            description="Add your Slack bot token and signing secret under Settings -> Integrations, then return here to enable channels and configure playbooks."
            action={
              <LinkButton
                to="/settings/$section"
                params={{ section: 'integrations' }}
                variant="primary"
                size="sm"
              >
                Open Integrations
              </LinkButton>
            }
          />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Strip
            cells={[
              {
                tone: ov.bot ? 'success' : 'warning',
                value: ov.bot?.team ?? 'Slack connected',
                label: ov.bot?.userId ? `bot ${ov.bot.userId}` : 'bot token configured',
              },
              {
                value: `${ov.totals.activeChannels} / ${ov.totals.channels}`,
                label: 'active channels',
              },
              {
                value: ov.totals.activeWatchers,
                label: 'active watchers',
              },
              ...(isAdmin
                ? [
                    {
                      value: ov.totals.memories,
                      label: 'saved memories',
                    },
                    ...(ov.knowledgeIndex
                      ? [
                          {
                            value: `${ov.knowledgeIndex.jiraIssues}${
                              ov.knowledgeIndex.jiraTotalEstimated
                                ? `/${ov.knowledgeIndex.jiraTotalEstimated}`
                                : ''
                            } · ${ov.knowledgeIndex.confluencePages}${
                              ov.knowledgeIndex.confluenceTotalEstimated
                                ? `/${ov.knowledgeIndex.confluenceTotalEstimated}`
                                : ''
                            }`,
                            label: (
                              <Link
                                to="/jira/knowledge"
                                className="hover:text-foreground hover:underline"
                              >
                                {ov.knowledgeIndex.jiraBackfillComplete === false ||
                                ov.knowledgeIndex.confluenceBackfillComplete === false
                                  ? 'Jira · Confluence (backfilling)'
                                  : ov.knowledgeIndex.confluenceAuthMode === 'global'
                                    ? 'Jira · Confluence (global token)'
                                    : ov.knowledgeIndex.confluenceAuthMode === 'user-pool'
                                      ? 'Jira · Confluence (user pool)'
                                      : 'Jira · Confluence indexed'}
                              </Link>
                            ),
                          },
                        ]
                      : []),
                  ]
                : []),
            ]}
          />

          <div className="overflow-hidden rounded-xl border border-line bg-panel">
            {filtered.length === 0 ? (
              <EmptyState
                icon={<Hash />}
                title={
                  query || filter === 'active'
                    ? 'No matching channels'
                    : isAdmin
                      ? 'No channels synced'
                      : 'No channels for your account'
                }
                description={
                  channels.length === 0
                    ? isAdmin
                      ? 'Click Refresh channels to load public and private channels visible to the Slack bot.'
                      : 'Only Slack channels where your account is a member are shown here.'
                    : 'Adjust your search or switch back to All channels.'
                }
              />
            ) : (
              <Table label="Slack channels">
                <thead>
                  <tr>
                    <Th>Channel</Th>
                    <Th>Repositories & Jira boards</Th>
                    <Th>Mode & trigger</Th>
                    <Th>Watchers</Th>
                    <Th align="right">Active</Th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => {
                    const isPlaybook = row.enabled && row.mode === 'playbook'
                    const repos = row.scope.repos ?? []
                    const boards = (row.boardIds ?? []).map((id) => ({
                      id,
                      board: boardsById.get(id),
                    }))
                    const hasPins = row.scope.all || repos.length > 0 || boards.length > 0
                    return (
                      <Tr key={row.channelId} onClick={() => selectChannel(row.channelId)}>
                        <Td>
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 text-[13px] font-semibold">
                              {row.isPrivate ? (
                                <Lock className="size-3 text-dim" />
                              ) : (
                                <Hash className="size-3 text-dim" />
                              )}
                              {row.name}
                            </span>
                            <span className="mono text-xs text-dim">{row.channelId}</span>
                            {!row.isMember ? <Tag tone="warning">not in channel</Tag> : null}
                          </div>
                        </Td>
                        <Td>
                          {!hasPins ? (
                            <span className="text-xs text-dim">No repos or boards pinned</span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1">
                              {row.scope.all ? (
                                <Tag tone="info">All repositories</Tag>
                              ) : (
                                <>
                                  {repos.slice(0, 2).map((pattern) => (
                                    <Tag key={pattern} mono>
                                      {pattern}
                                    </Tag>
                                  ))}
                                  {repos.length > 2 ? (
                                    <span className="text-xs text-dim">+{repos.length - 2}</span>
                                  ) : null}
                                </>
                              )}
                              {boards.slice(0, 3).map(({ id, board }) =>
                                board?.url ? (
                                  <a
                                    key={id}
                                    href={board.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="inline-flex"
                                  >
                                    <Tag tone="info" mono>
                                      {board.projectKey ?? board.name}
                                    </Tag>
                                  </a>
                                ) : (
                                  <Tag key={id} tone="info" mono>
                                    {board?.projectKey ?? board?.name ?? `#${id}`}
                                  </Tag>
                                ),
                              )}
                              {boards.length > 3 ? (
                                <span className="text-xs text-dim">+{boards.length - 3}</span>
                              ) : null}
                            </div>
                          )}
                        </Td>
                        <Td>
                          <div className="flex flex-wrap items-center gap-1">
                            <Tag tone={isPlaybook ? 'accent' : 'info'}>
                              {isPlaybook ? 'Playbook' : 'Assistant'}
                            </Tag>
                            <Tag>
                              {isPlaybook && row.triggerMode === 'smart'
                                ? 'Smart intent'
                                : '@mention only'}
                            </Tag>
                          </div>
                        </Td>
                        <Td className="text-xs text-muted">
                          {row.activeWatchers > 0 ? (
                            <Tag tone="accent">{row.activeWatchers} active</Tag>
                          ) : (
                            <span className="text-dim">—</span>
                          )}
                        </Td>
                        <Td align="right">
                          <div
                            role="presentation"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-1"
                          >
                            <Switch
                              label={<span className="sr-only">Enable #{row.name}</span>}
                              isSelected={row.enabled}
                              isDisabled={!canWrite}
                              onChange={(next) => toggleActive(row, next)}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              isIconOnly
                              aria-label={`Configure #${row.name}`}
                              onPress={() => selectChannel(row.channelId)}
                            >
                              <PanelRight className="size-3.5" />
                            </Button>
                          </div>
                        </Td>
                      </Tr>
                    )
                  })}
                </tbody>
              </Table>
            )}
            {channels.length > 0 ? (
              <ListFooter
                className="border-t border-line"
                shown={filtered.length}
                total={channels.length}
                noun="channels"
              />
            ) : null}
          </div>

          <PlaybookTemplatesDialog
            open={templatesOpen}
            onOpenChange={setTemplatesOpen}
            canWrite={canWrite}
          />
        </div>
      )}

      <SlackChannelSheet
        channelId={openChannelId}
        summary={selectedSummary}
        canWrite={canWrite}
        {...(openIndex >= 0 ? { index: openIndex, total: filtered.length } : {})}
        onClose={() => selectChannel(undefined)}
        {...(openIndex > 0
          ? { onPrevious: () => selectChannel(filtered[openIndex - 1]?.channelId) }
          : {})}
        {...(openIndex >= 0 && openIndex < filtered.length - 1
          ? { onNext: () => selectChannel(filtered[openIndex + 1]?.channelId) }
          : {})}
      />
    </Page>
  )
}
