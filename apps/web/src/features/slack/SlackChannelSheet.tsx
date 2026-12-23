import type {
  SlackOpsChannelMode,
  SlackOpsChannelView,
  SlackOpsSimulateResult,
  SlackOpsTriggerMode,
} from '@holtkeeper/api'
import { BookText, Check, FlaskConical, Loader2, Lock, Play, RefreshCw, Wand2 } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useSlackOpsChannel,
  useSlackOpsInspect,
  useSlackOpsTemplates,
  useUpdateSlackOpsChannel,
} from '../../api/queries.ts'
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
import { PlaybookTemplatesDialog } from './PlaybookTemplatesDialog.tsx'
import { streamSimulateSlackOps, tokenizeSlackInline } from './simulate-stream.ts'
import { SlackBoardPicker } from './SlackBoardPicker.tsx'
import { SlackRepoPicker } from './SlackRepoPicker.tsx'

const splitList = (raw: string): string[] =>
  raw
    .split(/[\n,]+/u)
    .map((item) => item.trim())
    .filter(Boolean)

function SlackInlineLine({ text }: { text: string }) {
  return (
    <>
      {tokenizeSlackInline(text).map((token, idx) => {
        if (token.kind === 'code') {
          return (
            <code key={idx} className="mono rounded bg-raise px-1 py-0.5 text-[11.5px]">
              {token.text}
            </code>
          )
        }
        if (token.kind === 'bold') {
          return <strong key={idx}>{token.text}</strong>
        }
        if (token.kind === 'italic') {
          return <em key={idx}>{token.text}</em>
        }
        if (token.kind === 'link') {
          return (
            <a
              key={idx}
              href={token.url}
              target="_blank"
              rel="noreferrer"
              className="text-accent underline"
            >
              {token.label}
            </a>
          )
        }
        return <Fragment key={idx}>{token.text}</Fragment>
      })}
    </>
  )
}

function SlackMrkdwnPreview({ text }: { text: string }) {
  const parts = text.split(/(```[\s\S]*?```)/gu)
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-panel p-2.5 text-xs leading-relaxed">
      <span className="text-[11px] font-medium text-dim">Slack thread reply preview</span>
      {parts.map((part, partIdx) => {
        if (!part) return null
        if (part.startsWith('```') && part.endsWith('```')) {
          const code = part.slice(3, -3).replace(/^\n/u, '')
          return (
            <pre
              key={partIdx}
              className="mono overflow-x-auto rounded border border-line bg-raise p-2 text-[11.5px]"
            >
              {code}
            </pre>
          )
        }
        return part.split('\n').map((line, lineIdx) => {
          const key = `${partIdx}-${lineIdx}`
          if (!line.trim()) return <div key={key} className="h-1" />
          const bullet = /^\s*[•-]\s+(.*)$/u.exec(line)
          if (bullet) {
            return (
              <div key={key} className="flex items-start gap-1.5 pl-1">
                <span aria-hidden className="text-dim">
                  •
                </span>
                <span className="min-w-0 flex-1 break-words">
                  <SlackInlineLine text={bullet[1] ?? ''} />
                </span>
              </div>
            )
          }
          return (
            <p key={key} className="break-words">
              <SlackInlineLine text={line} />
            </p>
          )
        })
      })}
    </div>
  )
}

function SimulationResult({ result }: { result: SlackOpsSimulateResult }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-raise p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone="info">Dry run</Tag>
        {result.repos.map((repo) => (
          <Tag key={repo} mono>
            {repo}
          </Tag>
        ))}
      </div>

      {result.replyText ? <SlackMrkdwnPreview text={result.replyText} /> : null}

      {result.proposal ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-panel p-3">
          <div className="flex items-center gap-2">
            <Tag tone="accent">{result.proposal.kind}</Tag>
            <span className="text-xs font-medium">Proposed confirmation card</span>
          </div>
          {result.proposal.items.map((item) => (
            <div
              key={`${item.repo}-${item.tag ?? item.targetEnvironment ?? ''}`}
              className="flex flex-col gap-1 border-t border-line pt-2 text-xs"
            >
              <span className="mono font-semibold">{item.repo}</span>
              <span className="text-muted">
                {item.sourceBranch ?? 'dev'} -&gt; {item.targetBranch ?? 'release'}
                {item.tag ? ` · tag ${item.tag}` : ''}
                {item.bump ? ` (${item.bump})` : ''}
                {item.targetEnvironment ? ` · deploy ${item.targetEnvironment}` : ''}
                {item.squash === false ? ' · squash off' : ''}
                {item.autoMerge ? ' · auto-merge on' : ''}
              </span>
              {item.tasks.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {item.tasks.map((task) => (
                    <Tag key={task.key} mono>
                      {task.key}
                    </Tag>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {result.actions.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Recorded actions</span>
          <pre className="mono max-h-48 overflow-auto rounded-lg border border-line bg-panel p-2 text-xs">
            {JSON.stringify(result.actions, null, 2)}
          </pre>
        </div>
      ) : null}
    </div>
  )
}

export function SlackChannelSheet({
  channelId,
  summary,
  canWrite,
  index,
  total,
  onClose,
  onPrevious,
  onNext,
}: {
  channelId: string | undefined
  summary: SlackOpsChannelView | undefined
  canWrite: boolean
  index?: number
  total?: number
  onClose: () => void
  onPrevious?: () => void
  onNext?: () => void
}) {
  const detail = useSlackOpsChannel(channelId)
  const templatesQuery = useSlackOpsTemplates()
  const update = useUpdateSlackOpsChannel()

  const channel = detail.data ?? summary
  const [tab, setTab] = useState<'config' | 'inspect' | 'simulate'>('config')
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const inspect = useSlackOpsInspect(channelId, tab === 'inspect')
  const templates = templatesQuery.data?.templates ?? []
  const effectiveTemplateId = selectedTemplateId || templates[0]?.id || ''

  const [enabled, setEnabled] = useState(false)
  const [mode, setMode] = useState<SlackOpsChannelMode>('assistant')
  const [scopeMode, setScopeMode] = useState<'patterns' | 'all'>('patterns')
  const [selectedRepos, setSelectedRepos] = useState<string[]>([])
  const [selectedBoards, setSelectedBoards] = useState<number[]>([])
  const [triggerMode, setTriggerMode] = useState<SlackOpsTriggerMode>('smart')
  const [allowChannelMembers, setAllowChannelMembers] = useState(false)
  const [notablePatterns, setNotablePatterns] = useState('')
  const [language, setLanguage] = useState('')
  const [playbook, setPlaybook] = useState('')
  const [simText, setSimText] = useState('')
  const [simResult, setSimResult] = useState<SlackOpsSimulateResult | undefined>()
  const [simRunning, setSimRunning] = useState(false)
  const [simSteps, setSimSteps] = useState<string[]>([])
  const [simStartedAt, setSimStartedAt] = useState<number | undefined>()
  const [simElapsedMs, setSimElapsedMs] = useState(0)
  const abortRef = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    if (!simRunning || simStartedAt === undefined) return undefined
    const timer = setInterval(() => {
      setSimElapsedMs(Date.now() - simStartedAt)
    }, 200)
    return () => clearInterval(timer)
  }, [simRunning, simStartedAt])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!channel) return
    setEnabled(channel.enabled)
    setMode(channel.mode)
    setScopeMode(channel.scope.all ? 'all' : 'patterns')
    setSelectedRepos(channel.scope.repos ?? [])
    setSelectedBoards(channel.boardIds ?? [])
    setTriggerMode(channel.triggerMode)
    setAllowChannelMembers(channel.allowChannelMembers)
    setNotablePatterns(channel.notableJobPatterns.join(', '))
    setLanguage(channel.language ?? '')
    setPlaybook(channel.playbook)
    abortRef.current?.abort()
    setSimRunning(false)
    setSimSteps([])
    setSimStartedAt(undefined)
    setSimElapsedMs(0)
    setSimResult(undefined)
  }, [
    channel?.channelId,
    channel?.updatedAt,
    channel?.enabled,
    channel?.mode,
    channel?.triggerMode,
    channel?.allowChannelMembers,
    channel?.language,
    channel?.playbook,
  ])

  const save = () => {
    if (!channel) return
    const notableJobPatterns = splitList(notablePatterns)
    update.mutate(
      {
        channelId: channel.channelId,
        input: {
          enabled,
          mode,
          scope: scopeMode === 'all' ? { all: true } : { repos: selectedRepos },
          boardIds: selectedBoards,
          triggerMode,
          allowChannelMembers,
          notableJobPatterns,
          language: language.trim() || null,
          playbook,
        },
      },
      {
        onSuccess: () => notify.success('Channel settings saved'),
        onError: (err) => notify.error('Could not save channel', messageOf(err)),
      },
    )
  }

  const runSimulation = async () => {
    if (!channel || !simText.trim()) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const started = Date.now()
    setSimRunning(true)
    setSimResult(undefined)
    setSimSteps(['Connecting to simulator…'])
    setSimStartedAt(started)
    setSimElapsedMs(0)
    try {
      const res = await streamSimulateSlackOps({
        channelId: channel.channelId,
        text: simText.trim(),
        signal: controller.signal,
        onProgress: (ev) => {
          if (ev.phase === 'done') return
          setSimSteps((prev) => (prev.at(-1) === ev.label ? prev : [...prev, ev.label]))
        },
      })
      if (abortRef.current === controller) setSimResult(res)
    } catch (err) {
      if (!controller.signal.aborted) {
        notify.error('Simulation failed', messageOf(err))
      }
    } finally {
      if (abortRef.current === controller) {
        setSimRunning(false)
        setSimStartedAt(undefined)
      }
    }
  }

  const cancelSimulation = () => {
    abortRef.current?.abort()
    abortRef.current = undefined
    setSimRunning(false)
    setSimStartedAt(undefined)
    setSimSteps([])
  }

  return (
    <SideSheet
      open={channelId !== undefined}
      onClose={onClose}
      id={channel ? `#${channel.name}` : undefined}
      title={channel ? `#${channel.name}` : 'Slack channel'}
      {...(index !== undefined ? { index } : {})}
      {...(total !== undefined ? { total } : {})}
      {...(onPrevious ? { onPrevious } : {})}
      {...(onNext ? { onNext } : {})}
      size="wide"
      tabs={{
        items: [
          { id: 'config', label: 'Configuration' },
          { id: 'inspect', label: 'How it works' },
          { id: 'simulate', label: 'Simulator' },
        ],
        selected: tab,
        onSelect: (id) =>
          setTab(id === 'inspect' ? 'inspect' : id === 'simulate' ? 'simulate' : 'config'),
      }}
      footer={
        tab === 'config' && canWrite ? (
          <Button variant="primary" size="sm" isPending={update.isPending} onPress={save}>
            Save channel settings
          </Button>
        ) : undefined
      }
    >
      {!channel ? (
        <div className="flex flex-col gap-3">
          <Placeholder className="h-20" />
          <Placeholder className="h-44" />
        </div>
      ) : tab === 'config' ? (
        <div className="flex flex-col gap-4">
          {!channel.isMember ? (
            <Notice tone="warning" title="Bot is not in this channel yet">
              Invite the Holtkeeper Slack app to #{channel.name} with{' '}
              <span className="mono">/invite @Holtkeeper</span> so it can receive messages and post
              release updates.
            </Notice>
          ) : null}

          <Panel title="Mode & activation">
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium">Channel mode</span>
                <Segmented
                  aria-label="Channel mode"
                  options={[
                    { id: 'assistant', label: 'Assistant (Q&A & Jira)' },
                    { id: 'playbook', label: 'Playbook (Releases & deploys)' },
                  ]}
                  value={mode}
                  onChange={setMode}
                  isDisabled={!canWrite}
                />
                <span className="text-xs text-muted">
                  {mode === 'playbook'
                    ? 'Runs release MRs, version tags, deploys and pipeline watchers using your playbook, and continues active release threads on replies.'
                    : 'Answers Confluence, codebase, package and environment questions and creates Jira tickets. Responds only when @mentioned — including inside threads where it was already tagged.'}
                </span>
              </div>

              <Switch
                label={
                  mode === 'playbook'
                    ? 'Enable Playbook release bot in this channel'
                    : 'Mark Assistant configuration as active in this channel'
                }
                description={
                  mode === 'playbook'
                    ? 'Listens according to the trigger mode below and never runs mutations without explicit confirmation.'
                    : 'Direct @mentions always work in Assistant mode and prioritize the repositories and Jira boards attached below.'
                }
                isSelected={enabled}
                onChange={setEnabled}
                isDisabled={!canWrite}
              />

              {mode === 'playbook' ? (
                <>
                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium">Trigger mode</span>
                    <Segmented
                      aria-label="Trigger mode"
                      options={[
                        { id: 'smart', label: 'Smart intent' },
                        { id: 'mention', label: '@mention only' },
                      ]}
                      value={triggerMode}
                      onChange={setTriggerMode}
                      isDisabled={!canWrite}
                    />
                    <span className="text-xs text-muted">
                      {triggerMode === 'mention'
                        ? 'Responds only when @mentioned — both in the channel and inside existing threads.'
                        : 'Smart intent evaluates top-level messages against your playbook and stays silent on unrelated chatter. Replies inside an active bot thread always continue.'}
                    </span>
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium">Who can confirm releases & deploys</span>
                    <Segmented
                      aria-label="Confirmation policy"
                      options={[
                        { id: 'grant', label: 'Holtkeeper releases:run' },
                        { id: 'members', label: 'Any channel member' },
                      ]}
                      value={allowChannelMembers ? 'members' : 'grant'}
                      onChange={(value) => setAllowChannelMembers(value === 'members')}
                      isDisabled={!canWrite}
                    />
                    <span className="text-xs text-muted">
                      Matching by Slack email requires the{' '}
                      <span className="mono">users:read.email</span> scope.
                    </span>
                  </div>
                </>
              ) : null}
            </div>
          </Panel>

          <Panel
            title={
              mode === 'playbook'
                ? 'Repository scope & Jira boards'
                : 'Pinned repositories & Jira boards'
            }
            description={
              mode === 'playbook'
                ? 'Limits which repositories this Slack channel can release or deploy, and prioritizes attached repositories (including group/* wildcards) and Jira boards in search.'
                : 'Prioritizes attached repositories or wildcard groups (e.g. wnf3/baccarat/*) and Jira boards when searching code, packages, Confluence and Jira, while keeping other projects searchable with lower priority.'
            }
          >
            <div className="flex flex-col gap-3">
              {mode === 'playbook' ? (
                <Segmented
                  aria-label="Repository scope mode"
                  options={[
                    { id: 'patterns', label: 'Selected repositories' },
                    { id: 'all', label: 'All repositories' },
                  ]}
                  value={scopeMode}
                  onChange={setScopeMode}
                  isDisabled={!canWrite}
                />
              ) : null}

              {mode === 'assistant' || scopeMode === 'patterns' ? (
                <SlackRepoPicker
                  selected={selectedRepos}
                  onChange={setSelectedRepos}
                  canWrite={canWrite}
                />
              ) : (
                <p className="text-xs text-muted">
                  All configured repositories visible to Holtkeeper are available in this channel.
                </p>
              )}

              <div className="border-t border-line pt-3">
                <SlackBoardPicker
                  selected={selectedBoards}
                  onChange={setSelectedBoards}
                  canWrite={canWrite}
                />
              </div>

              {mode === 'playbook' ? (
                <TextField
                  label="Notable CI job patterns"
                  placeholder="*cloudflare*, *cache*, *purge*, *migrat*"
                  mono
                  description="Matching pipeline jobs are announced explicitly with pass/fail status and a redacted log tail on failure."
                  value={notablePatterns}
                  onChange={setNotablePatterns}
                  isDisabled={!canWrite}
                />
              ) : null}

              <TextField
                label="Response language override"
                placeholder="Match user message language"
                description="Repository paths, branches, tags and job names always stay in English."
                value={language}
                onChange={setLanguage}
                isDisabled={!canWrite}
              />
            </div>
          </Panel>

          {mode === 'playbook' ? (
            <Panel
              title="Playbook"
              description="Natural-language instructions defining how the bot should handle requests in this channel."
            >
              <div className="flex flex-col gap-2">
                {canWrite ? (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {templates.length > 0 ? (
                      <select
                        aria-label="Playbook template"
                        className="h-8 rounded-lg border border-line bg-raise px-2.5 text-xs text-foreground"
                        value={effectiveTemplateId}
                        onChange={(e) => setSelectedTemplateId(e.target.value)}
                      >
                        {templates.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={!effectiveTemplateId}
                      onPress={() => {
                        const picked = templates.find((t) => t.id === effectiveTemplateId)
                        if (picked) setPlaybook(picked.playbook)
                      }}
                    >
                      <Wand2 className="size-3.5" />
                      Apply template
                    </Button>
                    <Button size="sm" variant="ghost" onPress={() => setTemplatesOpen(true)}>
                      <BookText className="size-3.5" />
                      Manage
                    </Button>
                  </div>
                ) : null}
                <TextField
                  label="Instructions"
                  placeholder="Describe when to create release MRs, how to confirm versions and which deploy steps to watch..."
                  multiline
                  rows={8}
                  value={playbook}
                  onChange={setPlaybook}
                  isDisabled={!canWrite}
                />
              </div>
            </Panel>
          ) : null}
          <PlaybookTemplatesDialog
            open={templatesOpen}
            onOpenChange={setTemplatesOpen}
            canWrite={canWrite}
            onApply={(nextPlaybook) => setPlaybook(nextPlaybook)}
          />
        </div>
      ) : tab === 'inspect' ? (
        <div className="flex flex-col gap-4">
          <Panel
            title="Execution flow"
            description="How Holtkeeper turns a Slack message into safe, tracked release and deploy steps."
          >
            <ol className="flex flex-col gap-2 text-xs text-muted">
              <li>
                <span className="font-semibold text-foreground">1. Resolve projects & memory:</span>{' '}
                matches colloquial names against repository paths, package names and saved aliases.
              </li>
              <li>
                <span className="font-semibold text-foreground">2. Propose confirmation card:</span>{' '}
                posts Block Kit buttons (Confirm, patch / minor / major, Cancel) with included Jira
                tasks and target branches before touching GitLab.
              </li>
              <li>
                <span className="font-semibold text-foreground">3. Execute release action:</span>{' '}
                creates release MRs with <span className="mono">squash=false</span> and auto-merge,
                or creates version tags and triggers manual deploy jobs.
              </li>
              <li>
                <span className="font-semibold text-foreground">4. Watch pipelines & report:</span>{' '}
                durable watchers follow MR merges, branch rollouts, tag pipelines and notable steps
                such as Cloudflare cache purge jobs.
              </li>
            </ol>
          </Panel>

          <Panel
            title="Scoped repository inspector"
            description="Live view of branches, tags, deploy environments, notable CI jobs and learned aliases."
          >
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted">
                  {inspect.data ? `${inspect.data.repos.length} repositories in scope` : ''}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  isPending={inspect.isFetching}
                  onPress={() => void inspect.refetch()}
                >
                  <RefreshCw className="size-3.5" />
                  Refresh
                </Button>
              </div>
              {inspect.isFetching && inspect.data ? (
                <div className="flex items-center gap-2 text-xs text-muted">
                  <Loader2 className="size-3.5 animate-spin text-accent" />
                  <span>Refreshing branches, tags and CI jobs from GitLab…</span>
                </div>
              ) : null}
              {inspect.isPending ? (
                <Placeholder className="h-32" />
              ) : !inspect.data?.repos.length ? (
                <p className="text-xs text-muted">
                  No repositories match the current channel scope. Select repositories in
                  Configuration and save first.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {inspect.data.repos.map((repo) => (
                    <li
                      key={repo.repo}
                      className="flex flex-col gap-1.5 rounded-lg border border-line bg-raise p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="mono font-semibold">{repo.repo}</span>
                        <Tag mono>
                          {repo.sourceBranch} -&gt; {repo.targetBranch}
                        </Tag>
                        {repo.latestVersion ? (
                          <Tag tone="info" mono>
                            {repo.latestVersion}
                          </Tag>
                        ) : null}
                        {repo.aheadCount !== undefined && repo.aheadCount > 0 ? (
                          <Tag tone="warning">{repo.aheadCount} ahead</Tag>
                        ) : null}
                      </div>
                      {repo.aliases.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-dim">Aliases:</span>
                          {repo.aliases.map((alias) => (
                            <Tag key={alias}>{alias}</Tag>
                          ))}
                        </div>
                      ) : null}
                      {repo.environments.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-dim">Environments:</span>
                          {repo.environments.map((env) => (
                            <Tag key={`${env.name}-${env.job}`} mono>
                              {env.name} ({env.job})
                            </Tag>
                          ))}
                        </div>
                      ) : null}
                      {repo.notableJobs.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="text-dim">Notable jobs:</span>
                          {repo.notableJobs.map((job) => (
                            <Tag key={job} tone="accent" mono>
                              {job}
                            </Tag>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Panel>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Panel
            title="Dry-run simulator"
            description="Test how the agent interprets a message using this channel's playbook, scope and memory. No Slack messages or GitLab mutations are sent."
          >
            <div className="flex flex-col gap-3">
              <TextField
                label="Sample Slack message"
                placeholder="e.g. Please release storefront and checkout API to release branch"
                multiline
                rows={4}
                value={simText}
                onChange={setSimText}
              />
              <div className="flex items-center justify-end gap-2">
                {simRunning ? (
                  <Button size="sm" variant="secondary" onPress={cancelSimulation}>
                    Cancel
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="primary"
                  isDisabled={!simText.trim()}
                  isPending={simRunning}
                  onPress={() => void runSimulation()}
                >
                  {simRunning ? null : <Play className="size-3.5" />}
                  {simRunning ? 'Simulating…' : 'Simulate'}
                </Button>
              </div>
              {simRunning ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex flex-col gap-2 rounded-xl border border-line bg-raise p-3"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium">Running dry-run simulation…</span>
                    <span className="mono text-dim">{(simElapsedMs / 1000).toFixed(1)}s</span>
                  </div>
                  <ul className="flex flex-col gap-1.5 text-xs">
                    {simSteps.map((step, idx) => {
                      const active = idx === simSteps.length - 1
                      return (
                        <li key={`${idx}-${step}`} className="flex items-center gap-2">
                          {active ? (
                            <Loader2 className="size-3.5 shrink-0 animate-spin text-accent" />
                          ) : (
                            <Check className="size-3.5 shrink-0 text-success" />
                          )}
                          <span className={active ? 'text-foreground' : 'text-muted'}>{step}</span>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ) : simResult ? (
                <SimulationResult result={simResult} />
              ) : (
                <div className="flex items-center gap-2 py-2 text-xs text-muted">
                  <FlaskConical className="size-4" />
                  <span>Enter a message to preview project resolution and confirmation cards.</span>
                </div>
              )}
            </div>
          </Panel>
          <div className="flex items-center gap-2 text-xs text-dim">
            <Lock className="size-3.5" />
            <span>
              Dry-run never executes createMergeRequest, createTag, playJob or saveMemory.
            </span>
          </div>
        </div>
      )}
    </SideSheet>
  )
}
