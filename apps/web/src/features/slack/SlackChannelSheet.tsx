import type {
  SlackOpsChannelView,
  SlackOpsSimulateResult,
  SlackOpsTriggerMode,
} from '@holtkeeper/api'
import { FlaskConical, Lock, Play, RefreshCw, Sparkles, Wand2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useSimulateSlackOps,
  useSlackOpsChannel,
  useSlackOpsInspect,
  useSlackOpsTemplate,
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

const splitList = (raw: string): string[] =>
  raw
    .split(/[\n,]+/u)
    .map((item) => item.trim())
    .filter(Boolean)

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

      {result.replyText ? (
        <div className="rounded-lg border border-line bg-panel p-2.5 text-xs whitespace-pre-wrap">
          {result.replyText}
        </div>
      ) : null}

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
  const templateQuery = useSlackOpsTemplate()
  const update = useUpdateSlackOpsChannel()
  const simulate = useSimulateSlackOps()

  const channel = detail.data ?? summary
  const [tab, setTab] = useState<'config' | 'inspect' | 'simulate'>('config')
  const inspect = useSlackOpsInspect(channelId, tab === 'inspect')

  const [enabled, setEnabled] = useState(false)
  const [scopeMode, setScopeMode] = useState<'patterns' | 'all'>('patterns')
  const [repoPatterns, setRepoPatterns] = useState('')
  const [triggerMode, setTriggerMode] = useState<SlackOpsTriggerMode>('smart')
  const [allowChannelMembers, setAllowChannelMembers] = useState(false)
  const [notablePatterns, setNotablePatterns] = useState('')
  const [language, setLanguage] = useState('')
  const [playbook, setPlaybook] = useState('')
  const [simText, setSimText] = useState('')
  const [simResult, setSimResult] = useState<SlackOpsSimulateResult | undefined>()

  useEffect(() => {
    if (!channel) return
    setEnabled(channel.enabled)
    setScopeMode(channel.scope.all ? 'all' : 'patterns')
    setRepoPatterns((channel.scope.repos ?? []).join('\n'))
    setTriggerMode(channel.triggerMode)
    setAllowChannelMembers(channel.allowChannelMembers)
    setNotablePatterns(channel.notableJobPatterns.join(', '))
    setLanguage(channel.language ?? '')
    setPlaybook(channel.playbook)
    setSimResult(undefined)
  }, [
    channel?.channelId,
    channel?.updatedAt,
    channel?.enabled,
    channel?.triggerMode,
    channel?.allowChannelMembers,
    channel?.language,
    channel?.playbook,
  ])

  const save = () => {
    if (!channel) return
    const repos = splitList(repoPatterns)
    const notableJobPatterns = splitList(notablePatterns)
    update.mutate(
      {
        channelId: channel.channelId,
        input: {
          enabled,
          scope: scopeMode === 'all' ? { all: true } : { repos },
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

  const runSimulation = () => {
    if (!channel || !simText.trim()) return
    simulate.mutate(
      { channelId: channel.channelId, text: simText.trim() },
      {
        onSuccess: (res) => setSimResult(res),
        onError: (err) => notify.error('Simulation failed', messageOf(err)),
      },
    )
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

          <Panel title="Activation & access">
            <div className="flex flex-col gap-3">
              <Switch
                label="Enable smart release bot in this channel"
                description="Listens according to the trigger mode below and never runs mutations without explicit confirmation."
                isSelected={enabled}
                onChange={setEnabled}
                isDisabled={!canWrite}
              />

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
                  Smart intent evaluates top-level messages against your playbook and stays silent
                  on unrelated chatter. Replies inside an active bot thread always continue.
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
            </div>
          </Panel>

          <Panel
            title="Repository scope"
            description="Limits which repositories this Slack channel can inspect, tag, merge or deploy."
          >
            <div className="flex flex-col gap-3">
              <Segmented
                aria-label="Repository scope mode"
                options={[
                  { id: 'patterns', label: 'Scoped patterns' },
                  { id: 'all', label: 'All repositories' },
                ]}
                value={scopeMode}
                onChange={setScopeMode}
                isDisabled={!canWrite}
              />

              {scopeMode === 'patterns' ? (
                <TextField
                  label="Repository patterns (comma or newline separated)"
                  placeholder={'work:acme/*\nwork:platform/checkout-api'}
                  multiline
                  rows={3}
                  mono
                  description="Use forge:group/* or exact forge:group/repo paths."
                  value={repoPatterns}
                  onChange={setRepoPatterns}
                  isDisabled={!canWrite}
                />
              ) : (
                <p className="text-xs text-muted">
                  All configured repositories visible to Holtkeeper are available in this channel.
                </p>
              )}

              <TextField
                label="Notable CI job patterns"
                placeholder="*cloudflare*, *cache*, *purge*, *migrat*"
                mono
                description="Matching pipeline jobs are announced explicitly with pass/fail status and a redacted log tail on failure."
                value={notablePatterns}
                onChange={setNotablePatterns}
                isDisabled={!canWrite}
              />

              <TextField
                label="Response language override"
                placeholder="Inherit repository Review language"
                description="Repository paths, branches, tags and job names always stay in English."
                value={language}
                onChange={setLanguage}
                isDisabled={!canWrite}
              />
            </div>
          </Panel>

          <Panel
            title="Playbook"
            description="Natural-language instructions defining how the bot should handle requests in this channel."
          >
            <div className="flex flex-col gap-2">
              {canWrite ? (
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={!templateQuery.data?.playbook}
                    onPress={() => {
                      if (templateQuery.data?.playbook) setPlaybook(templateQuery.data.playbook)
                    }}
                  >
                    <Wand2 className="size-3.5" />
                    Load release & deploy template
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
              {inspect.isPending ? (
                <Placeholder className="h-32" />
              ) : !inspect.data?.repos.length ? (
                <p className="text-xs text-muted">
                  No repositories match the current channel scope. Save scope patterns first.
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
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="primary"
                  isDisabled={!simText.trim()}
                  isPending={simulate.isPending}
                  onPress={runSimulation}
                >
                  {simulate.isPending ? (
                    <Sparkles className="size-3.5" />
                  ) : (
                    <Play className="size-3.5" />
                  )}
                  Simulate
                </Button>
              </div>
              {simResult ? (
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
