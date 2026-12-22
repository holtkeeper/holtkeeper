import type { JiraBoardView, JiraOverview, JiraRepoScope } from '@holtkeeper/api'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ExternalLink, Kanban, KeyRound, PanelRight, RefreshCw, Settings2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useJiraBoards,
  useJiraMyProjects,
  useJiraOverview,
  useRefreshJiraBoards,
  useRotateJiraWebhook,
  useUpdateJiraBoard,
  useUpdateJiraDefaults,
} from '../../api/queries.ts'
import { formatDateTime, formatRelative } from '../../lib/format.ts'
import {
  Button,
  CopyField,
  Dialog,
  EmptyState,
  ErrorState,
  LinkButton,
  ListFooter,
  Notice,
  Page,
  Placeholder,
  Segmented,
  Select,
  Strip,
  Switch,
  Table,
  Tag,
  Td,
  TextField,
  Th,
  Tr,
  notify,
} from '../../ui/index.ts'
import { CredentialDialog } from '../credentials/CredentialDialog.tsx'
import { JiraBotAccount } from '../credentials/JiraBotAccount.tsx'
import { useSession } from '../shell/session.ts'
import { JiraBoardSheet } from './JiraBoardSheet.tsx'

function DefaultsDialog({
  open,
  onOpenChange,
  overview,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  overview: JiraOverview
}) {
  const saveDefaults = useUpdateJiraDefaults()
  const rotateWebhook = useRotateJiraWebhook()

  const [credentialId, setCredentialId] = useState(overview.activeCredential?.id ?? '')
  const [defaultLanguage, setDefaultLanguage] = useState(overview.defaults.defaultLanguage ?? '')
  const [keepEnglishTerms, setKeepEnglishTerms] = useState(overview.defaults.keepEnglishTerms)
  const [repoScope, setRepoScope] = useState<JiraRepoScope>(overview.defaults.repoScope)
  const [settleSeconds, setSettleSeconds] = useState(String(overview.defaults.settleSeconds))
  const [webhookUrl, setWebhookUrl] = useState(overview.webhookUrl ?? '')

  useEffect(() => {
    setCredentialId(overview.activeCredential?.id ?? '')
    setDefaultLanguage(overview.defaults.defaultLanguage ?? '')
    setKeepEnglishTerms(overview.defaults.keepEnglishTerms)
    setRepoScope(overview.defaults.repoScope)
    setSettleSeconds(String(overview.defaults.settleSeconds))
    setWebhookUrl(overview.webhookUrl ?? '')
  }, [overview])

  const save = () => {
    const parsedSettle = Number(settleSeconds)
    const cleanSettle =
      Number.isInteger(parsedSettle) && parsedSettle >= 0 && parsedSettle <= 600 ? parsedSettle : 45
    saveDefaults.mutate(
      {
        ...(overview.credentials.length > 1 ? { credentialId: credentialId || null } : {}),
        defaultLanguage: defaultLanguage.trim() || null,
        keepEnglishTerms,
        repoScope,
        settleSeconds: cleanSettle,
      },
      {
        onSuccess: () => {
          notify.success('Jira defaults saved')
          onOpenChange(false)
        },
        onError: (err) => notify.error('Could not save defaults', messageOf(err)),
      },
    )
  }

  return (
    <Dialog
      isOpen={open}
      onOpenChange={onOpenChange}
      title="Jira QA defaults & webhook"
      description="Global language, repository discovery scope and optional instant webhook."
      footer={
        <>
          <Button variant="tertiary" onPress={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" isPending={saveDefaults.isPending} onPress={save}>
            Save defaults
          </Button>
        </>
      }
    >
      {credentialId || overview.activeCredential ? (
        <JiraBotAccount
          credentialId={credentialId || overview.activeCredential!.id}
          writable={overview.canWrite}
        />
      ) : null}

      {overview.credentials.length > 1 ? (
        <Select
          label="Active Jira credential"
          options={overview.credentials.map((cred) => ({
            id: cred.id,
            label: `${cred.name} (${cred.url})`,
          }))}
          value={credentialId}
          onChange={setCredentialId}
        />
      ) : null}

      <TextField
        label="Default comment language"
        placeholder={`Inherit Review language (${overview.fallbackLanguage})`}
        description="Leave blank to follow the global Review language setting."
        value={defaultLanguage}
        onChange={setDefaultLanguage}
      />

      <Switch
        label="Keep established technical & QA terms in English"
        description="Keeps terms such as API, endpoint, e2e, regression, smoke, race condition, paths and identifiers in English."
        isSelected={keepEnglishTerms}
        onChange={setKeepEnglishTerms}
      />

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium">Repository discovery scope</span>
        <Segmented
          aria-label="Repository discovery scope"
          options={[
            { id: 'all-accessible', label: 'All bot-accessible repos' },
            { id: 'fleet', label: 'Tracked fleet only' },
          ]}
          value={repoScope}
          onChange={setRepoScope}
        />
        <span className="text-xs text-muted">
          All bot-accessible repos finds merge requests, commits and unmerged branches across every
          repository the Git bot can read, even without webhooks or polling.
        </span>
      </div>

      <TextField
        label="Merge settling delay (seconds)"
        type="number"
        min={0}
        max={600}
        description="Waits briefly after a transition so a merge clicked right before moving the Jira card finishes landing."
        value={settleSeconds}
        onChange={setSettleSeconds}
      />

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-col">
            <span className="text-xs font-medium">Optional instant Jira webhook</span>
            <span className="text-xs text-muted">
              Active boards are polled automatically every{' '}
              {Math.round(overview.pollIntervalSeconds / 60)} min; add a Jira webhook
              (`jira:issue_updated`) only if you want instant delivery.
            </span>
          </div>
          <Button
            size="sm"
            variant="secondary"
            isPending={rotateWebhook.isPending}
            onPress={() =>
              rotateWebhook.mutate(undefined, {
                onSuccess: (res) => {
                  setWebhookUrl(res.webhookUrl)
                  notify.success('Webhook URL generated')
                },
                onError: (err) => notify.error('Could not issue webhook', messageOf(err)),
              })
            }
          >
            <KeyRound className="size-3.5" />
            {webhookUrl ? 'Rotate secret' : 'Generate URL'}
          </Button>
        </div>
        {webhookUrl ? <CopyField label="Webhook URL" value={webhookUrl} /> : null}
      </div>
    </Dialog>
  )
}

export function JiraBoardsPage() {
  const { can, canGlobal } = useSession()
  const isAdmin = canGlobal('settings:read')
  const search = useSearch({ from: '/app/jira' })
  const navigate = useNavigate()
  const overview = useJiraOverview()
  const boardsQuery = useJiraBoards()
  const refreshBoards = useRefreshJiraBoards()
  const updateBoard = useUpdateJiraBoard()

  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'active' | 'mine'>(() => (isAdmin ? 'all' : 'mine'))
  const [defaultsOpen, setDefaultsOpen] = useState(false)
  const [addingJira, setAddingJira] = useState(false)

  const effectiveFilter: 'all' | 'active' | 'mine' = isAdmin ? filter : 'mine'
  const canAddCredential = can('credentials:write')
  const ov = overview.data
  const myProjects = useJiraMyProjects(
    90,
    Boolean(ov?.activeCredential) && effectiveFilter === 'mine',
  )
  const myProjectSet = new Set(myProjects.data?.projectKeys ?? [])

  const boards = boardsQuery.data?.boards ?? []
  const canWrite = overview.data?.canWrite ?? boardsQuery.data?.canWrite ?? false

  const filtered = boards
    .filter((board) => {
      if (effectiveFilter === 'active' && !board.enabled) return false
      if (
        effectiveFilter === 'mine' &&
        (!board.projectKey || !myProjectSet.has(board.projectKey))
      ) {
        return false
      }
      const q = query.trim().toLowerCase()
      if (!q) return true
      return (
        board.name.toLowerCase().includes(q) ||
        (board.projectKey?.toLowerCase().includes(q) ?? false) ||
        (board.projectName?.toLowerCase().includes(q) ?? false) ||
        String(board.boardId).includes(q)
      )
    })
    .toSorted((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name))

  const openBoardId = search.board
  const openIndex =
    openBoardId === undefined ? -1 : filtered.findIndex((b) => b.boardId === openBoardId)
  const visiblePool = isAdmin ? boards : filtered
  const selectedSummary =
    openBoardId === undefined ? undefined : visiblePool.find((b) => b.boardId === openBoardId)
  const sheetBoardId = isAdmin ? openBoardId : selectedSummary?.boardId

  const selectBoard = (boardId: number | undefined) => {
    void navigate({
      to: '/jira',
      search: boardId ? { board: boardId } : {},
    })
  }

  const toggleActive = (row: JiraBoardView, next: boolean) => {
    updateBoard.mutate(
      { boardId: row.boardId, input: { enabled: next } },
      {
        onSuccess: (res) => {
          notify.success(
            next
              ? `Enabled ${row.name}${res.board.testingStatuses.length ? '' : ' — pick trigger statuses'}`
              : `Disabled ${row.name}`,
          )
          if (next && res.board.testingStatuses.length === 0) selectBoard(row.boardId)
        },
        onError: (err) => notify.error('Could not update board', messageOf(err)),
      },
    )
  }

  return (
    <Page
      crumbs={[{ label: 'Jira' }]}
      search={{
        value: query,
        onChange: setQuery,
        'aria-label': 'Find a Jira board',
        placeholder: 'Find a board or project key',
      }}
      filters={
        <Segmented
          aria-label="Board status filter"
          size="sm"
          options={
            isAdmin
              ? [
                  { id: 'all', label: 'All boards' },
                  { id: 'active', label: 'Active only' },
                  { id: 'mine', label: 'My boards (90d)' },
                ]
              : [{ id: 'mine', label: 'My boards (90d)' }]
          }
          value={effectiveFilter}
          onChange={(next) => {
            if (isAdmin) setFilter(next)
          }}
        />
      }
      actions={
        ov?.activeCredential && canWrite ? (
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              isPending={refreshBoards.isPending}
              onPress={() =>
                refreshBoards.mutate(undefined, {
                  onSuccess: (res) => notify.success(`Synced ${res.boards.length} Jira board(s)`),
                  onError: (err) => notify.error('Sync failed', messageOf(err)),
                })
              }
            >
              <RefreshCw className="size-3.5" />
              Refresh boards
            </Button>
            <Button size="sm" variant="secondary" onPress={() => setDefaultsOpen(true)}>
              <Settings2 className="size-3.5" />
              Defaults
            </Button>
          </div>
        ) : undefined
      }
    >
      {overview.isPending || boardsQuery.isPending ? (
        <div className="flex flex-col gap-3">
          <Placeholder className="h-16" />
          <Placeholder className="h-64" />
        </div>
      ) : overview.isError ? (
        <ErrorState error={overview.error} />
      ) : boardsQuery.isError ? (
        <ErrorState error={boardsQuery.error} />
      ) : !ov?.activeCredential ? (
        <div className="overflow-hidden rounded-xl border border-line bg-panel">
          <EmptyState
            icon={<Kanban />}
            title="Connect a technical Jira account"
            description="Add a Jira credential in Settings -> Integrations with read and comment access to your Jira projects, then return here to pick active boards."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                {canAddCredential ? (
                  <Button variant="primary" size="sm" onPress={() => setAddingJira(true)}>
                    Add Jira token
                  </Button>
                ) : null}
                <LinkButton
                  to="/settings/$section"
                  params={{ section: 'integrations' }}
                  variant={canAddCredential ? 'secondary' : 'primary'}
                  size="sm"
                >
                  Open Integrations
                </LinkButton>
              </div>
            }
          />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Strip
            cells={[
              {
                tone: ov.botError ? 'warning' : 'success',
                value: ov.bot ? ov.bot.displayName : ov.activeCredential.name,
                label: ov.activeCredential.flavor === 'cloud' ? 'Jira Cloud' : 'Data Center',
                caption: `· ${
                  ov.defaults.repoScope === 'all-accessible'
                    ? 'all accessible Git repos'
                    : 'tracked fleet'
                }`,
              },
              {
                value: `${ov.totals.activeBoards} / ${ov.totals.boards}`,
                label: 'active boards',
                caption: ov.hasWebhookSecret
                  ? `· webhook + ${Math.round(ov.pollIntervalSeconds / 60)}m polling`
                  : `· polling every ${Math.round(ov.pollIntervalSeconds / 60)}m`,
              },
              {
                value: ov.totals.posted30d,
                label: 'comments (30d)',
                caption: `· ${ov.totals.deltas30d} re-test deltas`,
              },
              {
                prefix: 'Language',
                value: ov.defaults.defaultLanguage ?? ov.fallbackLanguage,
                label: ov.defaults.keepEnglishTerms ? 'with English terms' : 'full translation',
              },
            ]}
          />

          {ov.botError ? (
            <Notice tone="warning" title="Jira bot check reported an error">
              {ov.botError}
            </Notice>
          ) : null}

          <div className="overflow-hidden rounded-xl border border-line bg-panel">
            {effectiveFilter === 'mine' && myProjects.isPending ? (
              <div className="p-4">
                <Placeholder className="h-40" />
              </div>
            ) : filtered.length === 0 ? (
              <EmptyState
                icon={<Kanban />}
                title={
                  effectiveFilter === 'mine' && myProjects.data && !myProjects.data.resolved
                    ? 'Jira account not linked'
                    : query || effectiveFilter !== 'all'
                      ? 'No matching boards'
                      : 'No boards visible'
                }
                description={
                  effectiveFilter === 'mine' && myProjects.data && !myProjects.data.resolved
                    ? 'Connect your personal Jira token in Account settings, or ensure your Holtkeeper email matches your Jira account.'
                    : effectiveFilter === 'mine'
                      ? 'No Jira issues assigned to or reported by you were updated in the last 90 days.'
                      : boards.length === 0
                        ? 'The technical Jira account cannot see any Agile boards yet, or boards need a refresh.'
                        : 'Adjust your search or switch back to All boards.'
                }
              />
            ) : (
              <Table label="Jira boards">
                <thead>
                  <tr>
                    <Th>Board</Th>
                    <Th>Project</Th>
                    <Th>Testing triggers</Th>
                    <Th>Language</Th>
                    <Th>30d activity</Th>
                    <Th align="right">Active</Th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => (
                    <Tr key={row.boardId} onClick={() => selectBoard(row.boardId)}>
                      <Td>
                        <div className="flex min-w-0 flex-col">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-semibold">{row.name}</span>
                            <span className="mono text-xs text-dim">#{row.boardId}</span>
                            <Tag>{row.type}</Tag>
                            {row.url ? (
                              <a
                                href={row.url}
                                target="_blank"
                                rel="noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                aria-label={`Open ${row.name} in Jira`}
                                className="text-muted hover:text-foreground"
                              >
                                <ExternalLink className="size-3" />
                              </a>
                            ) : null}
                          </div>
                          {row.lastError ? (
                            <span className="truncate text-xs text-danger" title={row.lastError}>
                              Poll error: {row.lastError}
                            </span>
                          ) : null}
                        </div>
                      </Td>
                      <Td>
                        {row.projectKey ? (
                          <div className="flex items-center gap-1.5">
                            <Tag mono>{row.projectKey}</Tag>
                            {row.projectName ? (
                              <span className="truncate text-xs text-muted">{row.projectName}</span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-xs text-dim">—</span>
                        )}
                      </Td>
                      <Td>
                        {row.testingStatusLabels.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {row.testingStatusLabels.slice(0, 3).map((st) => (
                              <Tag key={st.id} tone={row.enabled ? 'info' : 'default'}>
                                {st.name}
                              </Tag>
                            ))}
                            {row.testingStatusLabels.length > 3 ? (
                              <span className="text-xs text-dim">
                                +{row.testingStatusLabels.length - 3}
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-xs text-dim">
                            {row.enabled ? 'Pick statuses' : 'Auto on enable'}
                          </span>
                        )}
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-muted">
                        {row.effectiveLanguage}
                        {row.effectiveKeepEnglishTerms ? ' · EN terms' : ''}
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-muted">
                        {row.activity.posted30d > 0 || row.activity.skipped30d > 0 ? (
                          <span
                            title={
                              row.activity.lastAt ? formatDateTime(row.activity.lastAt) : undefined
                            }
                          >
                            {row.activity.posted30d} posted
                            {row.activity.deltas30d > 0 ? ` (${row.activity.deltas30d} Δ)` : ''}
                            {row.activity.lastAt ? ` · ${formatRelative(row.activity.lastAt)}` : ''}
                          </span>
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
                            label={<span className="sr-only">Enable {row.name}</span>}
                            isSelected={row.enabled}
                            isDisabled={!canWrite}
                            onChange={(next) => toggleActive(row, next)}
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            isIconOnly
                            aria-label={`Configure ${row.name}`}
                            onPress={() => selectBoard(row.boardId)}
                          >
                            <PanelRight className="size-3.5" />
                          </Button>
                        </div>
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
            {boards.length > 0 ? (
              <ListFooter
                className="border-t border-line"
                shown={filtered.length}
                total={boards.length}
                noun="boards"
              />
            ) : null}
          </div>

          <DefaultsDialog open={defaultsOpen} onOpenChange={setDefaultsOpen} overview={ov} />
        </div>
      )}

      <JiraBoardSheet
        boardId={sheetBoardId}
        summary={selectedSummary}
        {...(openIndex >= 0 ? { index: openIndex, total: filtered.length } : {})}
        fallbackLanguage={ov?.defaults.defaultLanguage ?? ov?.fallbackLanguage ?? 'English'}
        onClose={() => selectBoard(undefined)}
        {...(openIndex > 0
          ? { onPrevious: () => selectBoard(filtered[openIndex - 1]?.boardId) }
          : {})}
        {...(openIndex >= 0 && openIndex < filtered.length - 1
          ? { onNext: () => selectBoard(filtered[openIndex + 1]?.boardId) }
          : {})}
      />
      {addingJira ? (
        <CredentialDialog
          key="new-jira"
          initialKind="jira"
          isOpen
          onOpenChange={(open) => !open && setAddingJira(false)}
        />
      ) : null}
    </Page>
  )
}
