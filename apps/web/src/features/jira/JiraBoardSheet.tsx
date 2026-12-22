import type {
  JiraBoardView,
  JiraPreviewResult,
  JiraQaDeliveryRecord,
  JiraQaNoChangesPolicy,
} from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { Check, ExternalLink, FlaskConical, Send, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useJiraBoard,
  usePostJiraIssue,
  usePreviewJiraIssue,
  useUpdateJiraBoard,
} from '../../api/queries.ts'
import { formatDateTime, formatRelative } from '../../lib/format.ts'
import {
  Button,
  Notice,
  Panel,
  Placeholder,
  Segmented,
  SideSheet,
  Switch,
  Tag,
  TextField,
  notify,
} from '../../ui/index.ts'

const deliveryTones: Record<
  JiraQaDeliveryRecord['status'],
  'success' | 'warning' | 'danger' | 'info' | 'default'
> = {
  posted: 'success',
  skipped: 'default',
  pending: 'info',
  processing: 'warning',
  failed: 'danger',
}

type EnglishTermsChoice = 'inherit' | 'keep' | 'translate'

function PreviewCard({ result }: { result: JiraPreviewResult }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-raise p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mono text-[13px] font-semibold">{result.issueKey}</span>
        <Tag tone={result.isDelta ? 'info' : 'success'}>
          {result.isDelta ? `Round ${result.round} Delta` : 'Round 1 Full'}
        </Tag>
        <Tag>
          {result.language}
          {result.keepEnglishTerms ? ' · EN terms' : ''}
        </Tag>
        {result.skipped ? (
          <Tag tone="warning">Skipped: {result.skipReason ?? 'no changes'}</Tag>
        ) : null}
        {result.posted ? (
          <Tag tone="success" dot>
            Posted #{result.posted.commentId}
          </Tag>
        ) : null}
      </div>
      <p className="text-xs text-muted">{result.issueTitle}</p>

      {result.repos.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">Repositories:</span>
          {result.repos.map((repo) => (
            <Tag
              key={`${repo.forge}:${repo.path}`}
              mono
              tone={repo.tracked ? 'default' : 'info'}
              title={
                repo.tracked
                  ? 'Tracked repository'
                  : 'Untracked repository discovered via bot membership'
              }
            >
              {repo.path} ({repo.changes}){repo.tracked ? '' : ' · untracked'}
            </Tag>
          ))}
        </div>
      ) : null}

      {result.upgrades.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Detected dependency upgrades:</span>
          <div className="flex flex-wrap gap-1.5">
            {result.upgrades.map((u) => (
              <Tag key={`${u.repo}:${u.name}`} mono tone="info">
                {u.name} {u.from ?? '?'} -&gt; {u.to ?? '?'}
                {u.hasLibraryChanges ? ' · changelog' : ''}
                {u.hasApiDiff ? ' · API diff' : ''}
                {u.hasProjectImpact ? ' · project impact' : ''}
              </Tag>
            ))}
          </div>
        </div>
      ) : null}

      {result.renderedPreview ? (
        <pre className="mono max-h-80 overflow-auto rounded-lg border border-line bg-panel p-2.5 text-xs whitespace-pre-wrap">
          {result.renderedPreview}
        </pre>
      ) : null}
    </div>
  )
}

export function JiraBoardSheet({
  boardId,
  summary,
  index,
  total,
  fallbackLanguage,
  onClose,
  onPrevious,
  onNext,
}: {
  boardId: number | undefined
  summary: JiraBoardView | undefined
  index?: number
  total?: number
  fallbackLanguage: string
  onClose: () => void
  onPrevious?: () => void
  onNext?: () => void
}) {
  const detail = useJiraBoard(boardId)
  const update = useUpdateJiraBoard()
  const previewMutation = usePreviewJiraIssue()
  const postMutation = usePostJiraIssue()

  const board = detail.data?.board ?? summary
  const canWrite = detail.data?.canWrite ?? false

  const [tab, setTab] = useState<'config' | 'test'>('config')
  const [enabled, setEnabled] = useState(false)
  const [statuses, setStatuses] = useState<string[]>([])
  const [customStatus, setCustomStatus] = useState('')
  const [language, setLanguage] = useState('')
  const [englishChoice, setEnglishChoice] = useState<EnglishTermsChoice>('inherit')
  const [onNoChanges, setOnNoChanges] = useState<JiraQaNoChangesPolicy>('skip')
  const [readQaComments, setReadQaComments] = useState(true)
  const [instructions, setInstructions] = useState('')
  const [testKey, setTestKey] = useState('')
  const [previewResult, setPreviewResult] = useState<JiraPreviewResult | undefined>()

  useEffect(() => {
    if (!board) return
    setEnabled(board.enabled)
    setStatuses(board.testingStatuses)
    setLanguage(board.language ?? '')
    setEnglishChoice(
      board.keepEnglishTerms === undefined
        ? 'inherit'
        : board.keepEnglishTerms
          ? 'keep'
          : 'translate',
    )
    setOnNoChanges(board.onNoChanges)
    setReadQaComments(board.readQaComments)
    setInstructions(board.instructions ?? '')
    setPreviewResult(undefined)
  }, [
    board?.boardId,
    board?.enabled,
    board?.updatedAt,
    board?.language,
    board?.keepEnglishTerms,
    board?.onNoChanges,
    board?.readQaComments,
    board?.instructions,
  ])

  const toggleStatus = (id: string) => {
    setStatuses((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const addCustomStatus = () => {
    const trimmed = customStatus.trim()
    if (!trimmed) return
    if (!statuses.includes(trimmed)) setStatuses((prev) => [...prev, trimmed])
    setCustomStatus('')
  }

  const save = () => {
    if (!board) return
    update.mutate(
      {
        boardId: board.boardId,
        input: {
          enabled,
          testingStatuses: statuses,
          language: language.trim() || null,
          keepEnglishTerms: englishChoice === 'inherit' ? null : englishChoice === 'keep',
          onNoChanges,
          readQaComments,
          instructions: instructions.trim() || null,
        },
      },
      {
        onSuccess: () => notify.success('Board updated'),
        onError: (err) => notify.error('Could not save board', messageOf(err)),
      },
    )
  }

  const runPreview = (post: boolean) => {
    const key = testKey.trim().toUpperCase()
    if (!key || !board) return
    const mutation = post ? postMutation : previewMutation
    mutation.mutate(
      { boardId: board.boardId, issueKey: key },
      {
        onSuccess: (res) => {
          setPreviewResult(res)
          if (post && res.posted) notify.success(`Posted comment on ${res.issueKey}`)
        },
        onError: (err) => notify.error(post ? 'Post failed' : 'Preview failed', messageOf(err)),
      },
    )
  }

  return (
    <SideSheet
      open={boardId !== undefined}
      onClose={onClose}
      id={board ? `#${board.boardId}` : undefined}
      title={board?.name ?? 'Jira board'}
      {...(index !== undefined ? { index } : {})}
      {...(total !== undefined ? { total } : {})}
      {...(onPrevious ? { onPrevious } : {})}
      {...(onNext ? { onNext } : {})}
      size="wide"
      tabs={{
        items: [
          { id: 'config', label: 'Workflow & rules' },
          { id: 'test', label: 'Preview & activity' },
        ],
        selected: tab,
        onSelect: (id) => setTab(id === 'test' ? 'test' : 'config'),
      }}
      footer={
        tab === 'config' && canWrite ? (
          <Button variant="primary" size="sm" isPending={update.isPending} onPress={save}>
            Save board settings
          </Button>
        ) : undefined
      }
    >
      {!board ? (
        <div className="flex flex-col gap-3">
          <Placeholder className="h-20" />
          <Placeholder className="h-44" />
        </div>
      ) : tab === 'config' ? (
        <div className="flex flex-col gap-4">
          <Notice title="How QA comments work on this board">
            When an issue moves into one of the selected Testing statuses after activation, the bot
            collects changes across every repository it can access (tracked or untracked, plus
            library version upgrades and API/usage impact) and posts a QA brief. If QA returns the
            issue to development and it later re-enters Testing, the bot posts a follow-up delta
            comment covering only what changed since the previous pass.
          </Notice>

          <Panel title="Activation">
            <div className="flex flex-col gap-2">
              <Switch
                label="Active on this board"
                description={
                  board.activatedAt
                    ? `Active since ${formatDateTime(board.activatedAt)} (earlier issues in Testing are left untouched)`
                    : 'Only transitions occurring after you enable the board trigger automatic comments'
                }
                isSelected={enabled}
                onChange={setEnabled}
                isDisabled={!canWrite}
              />
              {board.url ? (
                <a
                  href={board.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-muted hover:text-foreground"
                >
                  Open board in Jira <ExternalLink className="size-3" />
                </a>
              ) : null}
            </div>
          </Panel>

          <Panel
            title="Testing trigger statuses"
            description="Select the workflow statuses on this board that mean an issue is ready for QA / Testing."
          >
            <div className="flex flex-col gap-3">
              {detail.isPending && !board.columns ? (
                <Placeholder className="h-24" />
              ) : board.columns?.length ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {board.columns.map((col) => (
                    <div
                      key={col.name}
                      className="flex flex-col gap-1.5 rounded-lg border border-line bg-raise p-2.5"
                    >
                      <span className="text-xs font-medium text-muted">{col.name}</span>
                      <div className="flex flex-wrap gap-1.5">
                        {col.statuses.map((st) => {
                          const active = statuses.includes(st.id)
                          return (
                            <button
                              key={st.id}
                              type="button"
                              disabled={!canWrite}
                              onClick={() => toggleStatus(st.id)}
                              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition ${
                                active
                                  ? 'border-accent bg-accent/15 font-medium text-foreground'
                                  : 'border-line bg-panel text-muted hover:text-foreground'
                              } disabled:opacity-60`}
                            >
                              {active ? <Check className="size-3" /> : null}
                              <span>{st.name}</span>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted">
                  Board columns could not be loaded automatically; enter status names or IDs below.
                </p>
              )}

              {canWrite ? (
                <div className="flex items-end gap-2">
                  <TextField
                    label="Add status name or ID"
                    placeholder="e.g. Ready for QA"
                    value={customStatus}
                    onChange={setCustomStatus}
                    className="flex-1"
                  />
                  <Button size="sm" variant="secondary" onPress={addCustomStatus}>
                    Add
                  </Button>
                </div>
              ) : null}

              {statuses.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted">Selected:</span>
                  {statuses.map((id) => {
                    const label =
                      board.columns?.flatMap((c) => c.statuses).find((s) => s.id === id)?.name ?? id
                    return (
                      <Tag key={id} tone="info">
                        {label}
                      </Tag>
                    )
                  })}
                </div>
              ) : (
                <p className="text-xs text-warning">
                  Pick at least one status so transitions into Testing can be detected.
                </p>
              )}
            </div>
          </Panel>

          <Panel
            title="Language & re-test rules"
            description="Controls prose language, English technical terminology and QA bounce behavior."
          >
            <div className="flex flex-col gap-3">
              <TextField
                label="Comment language override"
                placeholder={`Inherited default (${fallbackLanguage})`}
                description="Leave blank to inherit the global/Review prose language."
                value={language}
                onChange={setLanguage}
                isDisabled={!canWrite}
              />

              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium">Technical & QA terminology</span>
                <Segmented
                  aria-label="English technical terms"
                  options={[
                    { id: 'inherit', label: 'Inherit default' },
                    { id: 'keep', label: 'Keep English terms' },
                    { id: 'translate', label: 'Translate all' },
                  ]}
                  value={englishChoice}
                  onChange={setEnglishChoice}
                  isDisabled={!canWrite}
                />
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium">When an issue has zero Git changes</span>
                <Segmented
                  aria-label="Zero Git changes behavior"
                  options={[
                    { id: 'skip', label: 'Skip silently' },
                    { id: 'short-note', label: 'Post short note' },
                  ]}
                  value={onNoChanges}
                  onChange={setOnNoChanges}
                  isDisabled={!canWrite}
                />
              </div>

              <Switch
                label="Correlate intermediate QA comments on re-test (Round 2+)"
                description="Reads non-bot Jira comments posted since the previous testing pass to verify how new commits address QA feedback."
                isSelected={readQaComments}
                onChange={setReadQaComments}
                isDisabled={!canWrite}
              />

              <TextField
                label="Additional testing instructions (optional)"
                placeholder="e.g. Highlight mobile Safari layout and WebSocket reconnect risks"
                multiline
                rows={3}
                value={instructions}
                onChange={setInstructions}
                isDisabled={!canWrite}
              />
            </div>
          </Panel>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Panel
            title="Preview or post on an issue"
            description="Dry-run discovery (tracked + untracked repos and dependency upgrades) without writing to Jira, or post immediately."
          >
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-end gap-2">
                <TextField
                  label="Issue key"
                  placeholder={board.projectKey ? `${board.projectKey}-123` : 'ABC-123'}
                  mono
                  value={testKey}
                  onChange={setTestKey}
                  className="min-w-44 flex-1"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={!testKey.trim()}
                  isPending={previewMutation.isPending}
                  onPress={() => runPreview(false)}
                >
                  <Sparkles className="size-3.5" />
                  Preview
                </Button>
                {canWrite ? (
                  <Button
                    size="sm"
                    variant="primary"
                    isDisabled={!testKey.trim()}
                    isPending={postMutation.isPending}
                    onPress={() => runPreview(true)}
                  >
                    <Send className="size-3.5" />
                    Post to Jira
                  </Button>
                ) : null}
              </div>

              {previewResult ? <PreviewCard result={previewResult} /> : null}
            </div>
          </Panel>

          <Panel
            title="Recent deliveries on this board"
            description="Latest transitions processed or skipped for this board."
          >
            {detail.isPending ? (
              <Placeholder className="h-24" />
            ) : !detail.data?.deliveries.length ? (
              <div className="flex items-center gap-2 py-3 text-xs text-muted">
                <FlaskConical className="size-4" />
                <span>No transitions recorded on this board yet.</span>
              </div>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {detail.data.deliveries.map((del) => (
                  <li key={del.id} className="flex flex-col gap-1 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to="/releases/qa/$key"
                        params={{ key: del.issueKey }}
                        className="mono font-semibold hover:underline"
                      >
                        {del.issueKey}
                      </Link>
                      <Tag tone={deliveryTones[del.status]} dot>
                        {del.status}
                      </Tag>
                      {del.round ? (
                        <Tag tone={del.round >= 2 ? 'info' : 'default'}>
                          {del.round >= 2 ? `Round ${del.round} Δ` : 'Round 1'}
                        </Tag>
                      ) : null}
                      <span className="text-muted">to {del.transitionStatus}</span>
                      <span className="ms-auto text-dim" title={formatDateTime(del.createdAt)}>
                        {formatRelative(del.createdAt)}
                      </span>
                    </div>
                    {del.issueTitle ? (
                      <span className="truncate text-muted">{del.issueTitle}</span>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 text-dim">
                      {del.repos.map((r) => (
                        <Tag key={r} mono>
                          {r.slice(r.indexOf(':') + 1)}
                        </Tag>
                      ))}
                      {del.skipReason ? <span>{del.skipReason}</span> : null}
                      {del.error ? <span className="text-danger">{del.error}</span> : null}
                      {del.commentUrl ? (
                        <a
                          href={del.commentUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-muted hover:text-foreground"
                        >
                          Jira comment <ExternalLink className="size-3" />
                        </a>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </SideSheet>
  )
}
