import type { SlackOpsRunRecord, SlackOpsWatcherRecord } from '@holtkeeper/api'
import { History, Loader2, StopCircle } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useCancelSlackOpsWatcher, useMe, useSlackOpsActivity } from '../../api/queries.ts'
import { canGlobal } from '../../lib/access.ts'
import { formatDateTime, formatRelative } from '../../lib/format.ts'
import {
  Button,
  EmptyState,
  ErrorState,
  Page,
  Panel,
  Placeholder,
  SideSheet,
  Table,
  Tag,
  Td,
  Th,
  Tr,
  notify,
} from '../../ui/index.ts'

const watcherTones: Record<
  SlackOpsWatcherRecord['status'],
  'info' | 'success' | 'danger' | 'default'
> = {
  active: 'info',
  done: 'success',
  failed: 'danger',
  canceled: 'default',
}

const outcomeTones: Record<
  SlackOpsRunRecord['outcome'],
  'info' | 'success' | 'danger' | 'accent' | 'default'
> = {
  executed: 'success',
  proposed: 'accent',
  replied: 'info',
  ignored: 'default',
  failed: 'danger',
}

export function SlackActivityPage() {
  const me = useMe()
  const activityQuery = useSlackOpsActivity()
  const cancelWatcher = useCancelSlackOpsWatcher()
  const [selectedRun, setSelectedRun] = useState<SlackOpsRunRecord | undefined>()

  const canWrite = canGlobal(me.data?.principal, 'settings:write')
  const watchers = activityQuery.data?.watchers ?? []
  const runs = activityQuery.data?.runs ?? []
  const active = activityQuery.data?.active ?? []

  return (
    <Page crumbs={[{ label: 'Slack', link: { to: '/slack' } }, { label: 'Activity' }]}>
      {activityQuery.isPending ? (
        <div className="flex flex-col gap-3">
          <Placeholder className="h-44" />
          <Placeholder className="h-64" />
        </div>
      ) : activityQuery.isError ? (
        <ErrorState error={activityQuery.error} />
      ) : (
        <div className="flex flex-col gap-4">
          {active.length > 0 ? (
            <Panel
              title="In progress"
              description="Slack messages the agent is working on right now."
            >
              <ul className="flex flex-col gap-2">
                {active.map((turn) => (
                  <li
                    key={`${turn.channelId}-${turn.threadTs}`}
                    className="flex items-start gap-2.5 rounded-lg border border-line bg-raise p-3 text-xs"
                  >
                    <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-accent" />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{turn.actorName}</span>
                        <span className="mono text-dim">{turn.channelId}</span>
                        <span className="text-dim" title={formatDateTime(turn.startedAt)}>
                          started {formatRelative(turn.startedAt)}
                        </span>
                      </div>
                      <span className="truncate text-muted">{turn.triggerText}</span>
                      {turn.step ? <span className="text-accent">{turn.step}</span> : null}
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          <Panel
            title="Watchers"
            description="Durable MR merge, branch pipeline and tag deployment watchers posting updates back to Slack threads."
          >
            {watchers.length === 0 ? (
              <EmptyState
                icon={<History />}
                title="No watchers yet"
                description="Confirm a release MR, version tag or deploy card in Slack to track its rollout here."
              />
            ) : (
              <Table label="Slack watchers">
                <thead>
                  <tr>
                    <Th>Repository</Th>
                    <Th>Kind</Th>
                    <Th>Status</Th>
                    <Th>Channel</Th>
                    <Th>Updated</Th>
                    <Th align="right">Actions</Th>
                  </tr>
                </thead>
                <tbody>
                  {watchers.map((watcher) => (
                    <Tr key={watcher.id}>
                      <Td>
                        <div className="flex flex-col gap-0.5">
                          <span className="mono text-xs font-semibold">{watcher.repo}</span>
                          {watcher.error ? (
                            <span
                              className="max-w-72 truncate text-xs text-danger"
                              title={watcher.error}
                            >
                              {watcher.error}
                            </span>
                          ) : null}
                        </div>
                      </Td>
                      <Td>
                        <Tag mono>{watcher.kind}</Tag>
                      </Td>
                      <Td>
                        <Tag tone={watcherTones[watcher.status]} dot>
                          {watcher.status}
                        </Tag>
                      </Td>
                      <Td className="mono text-xs text-muted">{watcher.channelId}</Td>
                      <Td className="whitespace-nowrap text-xs text-muted">
                        <span title={formatDateTime(watcher.updatedAt)}>
                          {formatRelative(watcher.updatedAt)}
                        </span>
                      </Td>
                      <Td align="right">
                        {canWrite && watcher.status === 'active' ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            isPending={cancelWatcher.isPending}
                            onPress={() =>
                              cancelWatcher.mutate(watcher.id, {
                                onSuccess: () => notify.success('Watcher canceled'),
                                onError: (err) => notify.error('Cancel failed', messageOf(err)),
                              })
                            }
                          >
                            <StopCircle className="size-3.5" />
                            Cancel
                          </Button>
                        ) : null}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Panel>

          <Panel
            title="Agent runs"
            description="Select a run to inspect its actions and sanitized transcript."
          >
            {runs.length === 0 ? (
              <EmptyState
                icon={<History />}
                title="No agent runs yet"
                description="Incoming messages and button confirmations handled by the Slack agent appear here."
              />
            ) : (
              <Table label="Slack agent runs">
                <thead>
                  <tr>
                    <Th>Actor</Th>
                    <Th>Channel</Th>
                    <Th>Message</Th>
                    <Th>Outcome</Th>
                    <Th>Actions</Th>
                    <Th>When</Th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                    <Tr key={run.id} onClick={() => setSelectedRun(run)}>
                      <Td className="whitespace-nowrap text-xs font-medium">{run.actorName}</Td>
                      <Td className="mono text-xs text-muted">{run.channelId}</Td>
                      <Td className="max-w-80 truncate text-xs text-muted">{run.triggerText}</Td>
                      <Td>
                        <Tag tone={outcomeTones[run.outcome]} dot>
                          {run.outcome}
                        </Tag>
                      </Td>
                      <Td className="text-xs text-muted">{run.actions.length}</Td>
                      <Td className="whitespace-nowrap text-xs text-muted">
                        <span title={formatDateTime(run.createdAt)}>
                          {formatRelative(run.createdAt)}
                        </span>
                        {run.costUsd !== undefined ? (
                          <span className="mono text-dim"> · ${run.costUsd.toFixed(3)}</span>
                        ) : null}
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Panel>
        </div>
      )}

      <SideSheet
        open={selectedRun !== undefined}
        onClose={() => setSelectedRun(undefined)}
        id={selectedRun?.id}
        title={selectedRun ? `Run by ${selectedRun.actorName}` : 'Agent run'}
        size="wide"
      >
        {selectedRun ? (
          <div className="flex flex-col gap-4">
            <Panel title="Trigger">
              <p className="text-xs whitespace-pre-wrap">{selectedRun.triggerText}</p>
            </Panel>
            <Panel title="Actions">
              <pre className="mono max-h-56 overflow-auto rounded-lg border border-line bg-raise p-2.5 text-xs">
                {JSON.stringify(selectedRun.actions, null, 2)}
              </pre>
            </Panel>
            <Panel title="Transcript">
              <pre className="mono max-h-96 overflow-auto rounded-lg border border-line bg-raise p-2.5 text-xs">
                {JSON.stringify(selectedRun.transcript, null, 2)}
              </pre>
            </Panel>
          </div>
        ) : null}
      </SideSheet>
    </Page>
  )
}
