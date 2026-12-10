import type {
  CommitConventionsCheckResult,
  PageDirectiveView,
  RepoRef,
  ReviewRulesConventions,
  ReviewRulesPageView,
} from '@holtkeeper/api'
import { useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { useState } from 'react'

import { ApiError, messageOf } from '../../api/client.ts'
import {
  useCommitConventions,
  useEffectiveReviewRules,
  useReviewDefaults,
  useReviewRuleMutations,
  useRulesPage,
  useSettingMutations,
} from '../../api/queries.ts'
import { useCheckCommitConventions } from '../../api/settings-analyzers.ts'
import { plural } from '../../lib/format.ts'
import {
  type AssetsForm,
  type RulesSection,
  assetsFormOf,
  assetsValueOf,
  insertAfterLine,
  parseFiles,
  pickRulesSection,
  proposalOriginLabel,
  pushRulesLabel,
  rulesSections,
} from '../../lib/review-rules.ts'
import {
  Button,
  ErrorState,
  Markdown,
  Notice,
  Panel,
  Placeholder,
  Segmented,
  Switch,
  Tag,
  TagInput,
  TextField,
  notify,
} from '../../ui/index.ts'
import { AutoApproveCard } from './AutoApproveCard.tsx'
import { AutomaticReviewCard } from './AutomaticReviewCard.tsx'

const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409

const preClass =
  'mono max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-raise p-3 text-xs'

type Mutations = ReturnType<typeof useReviewRuleMutations>

const problemsOf = (body: unknown): { line: number; message: string }[] => {
  if (typeof body !== 'object' || body === null || !('problems' in body)) return []
  const { problems } = body
  if (!Array.isArray(problems)) return []
  return problems.flatMap((item: unknown) =>
    typeof item === 'object' &&
    item !== null &&
    'line' in item &&
    'message' in item &&
    typeof item.line === 'number' &&
    typeof item.message === 'string'
      ? [{ line: item.line, message: item.message }]
      : [],
  )
}

const statusTone = (status: PageDirectiveView['status']) =>
  status === 'ok' ? 'default' : status === 'forbidden' ? 'info' : 'warning'

function ForgeLink({ url, children }: { url: string | undefined; children: string }) {
  if (!url) return <span className="mono text-xs">{children}</span>
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="mono inline-flex items-center gap-1 text-xs hover:underline"
    >
      {children}
      <ExternalLink className="size-3 text-muted" />
    </a>
  )
}

function PageSection({ view, mutations }: { view: ReviewRulesPageView; mutations: Mutations }) {
  const [text, setText] = useState(view.text)
  const [applied, setApplied] = useState<string[]>([])
  const [problems, setProblems] = useState<{ line: number; message: string }[]>([])
  const dirty = text !== view.text
  const save = () =>
    mutations.savePage.mutate(
      {
        text,
        expectedVersion: view.version,
        ...(applied.length && { appliedProposalIds: applied }),
      },
      {
        onSuccess: () => {
          setApplied([])
          setProblems([])
          notify.success('Rules page saved')
        },
        onError: (error) => {
          if (error instanceof ApiError && error.status === 400) setProblems(problemsOf(error.body))
          notify.error(
            isConflict(error)
              ? 'The page changed meanwhile; reload and try again'
              : messageOf(error),
          )
        },
      },
    )
  const accept = (id: string, insert: string, afterLine: number) => {
    setText((current) => insertAfterLine(current, afterLine, insert))
    setApplied((current) => [...current, id])
  }
  const reject = (id: string) =>
    mutations.setStatus.mutate(
      { ids: [id], status: 'dropped' },
      { onError: (error) => notify.error(messageOf(error)) },
    )
  const open = view.suggestions.filter((item) => !applied.includes(item.id))
  return (
    <div className="flex flex-col gap-5">
      <Panel
        variant="flush"
        title="Rules page"
        description="Markdown with includes (@./path, @forge:repo//path, @forge:repo) and Holtkeeper blocks (@@defaults, @@image-checks). The bot reads it top to bottom; the later place wins."
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-1.5">
            <Tag>{view.stored ? `Version ${view.version}` : 'Computed from the repository'}</Tag>
            <Tag>
              Defaults {view.defaults.on}/{view.defaults.total}
            </Tag>
            <Tag>
              Image checks{' '}
              {view.imageChecks.enabled
                ? `${view.imageChecks.on}/${view.imageChecks.total}`
                : 'off'}
            </Tag>
          </div>
          <TextField
            label="Page"
            value={text}
            onChange={setText}
            multiline
            mono
            isDisabled={!view.canManage}
          />
          {problems.length ? (
            <Notice tone="danger" title="Lines that cannot be saved">
              <ul className="list-disc pl-4">
                {problems.map((problem) => (
                  <li key={`${problem.line}:${problem.message}`}>
                    Line {problem.line}: {problem.message}
                  </li>
                ))}
              </ul>
            </Notice>
          ) : null}
          {view.warnings.length ? (
            <Notice tone="warning" title="Warnings">
              <ul className="list-disc pl-4">
                {view.warnings.map((warning) => (
                  <li key={`${warning.line ?? ''}:${warning.message}`}>{warning.message}</li>
                ))}
              </ul>
            </Notice>
          ) : null}
          {view.canManage ? (
            <div className="flex gap-2">
              <Button
                variant="primary"
                onPress={save}
                isDisabled={!dirty && !applied.length}
                isPending={mutations.savePage.isPending}
              >
                Save
              </Button>
              <Button
                onPress={() => {
                  setText(view.text)
                  setApplied([])
                }}
                isDisabled={!dirty}
              >
                Discard
              </Button>
            </div>
          ) : null}
        </div>
      </Panel>
      <Panel variant="flush" title="Includes and blocks">
        <ul className="flex flex-col gap-1">
          {view.directives.map((directive) => (
            <li key={directive.line} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="mono text-xs text-muted">{directive.line}</span>
              <ForgeLink url={directive.url}>{directive.label}</ForgeLink>
              {directive.rules !== undefined ? (
                <span className="text-xs text-muted">{plural(directive.rules, 'rule')}</span>
              ) : null}
              {directive.status !== 'ok' ? (
                <Tag tone={statusTone(directive.status)}>{directive.status}</Tag>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>
      <Panel
        variant="flush"
        title="Suggestions"
        description="Rules the reviews suggested. Accept puts the line on the page; Save marks it applied."
      >
        {open.length ? (
          <ul className="flex flex-col gap-2">
            {open.map((item) => (
              <li key={item.id} className="flex flex-col gap-1 rounded-xl border border-line p-3">
                <span className="text-sm">{item.text}</span>
                <span className="text-xs text-muted">
                  {proposalOriginLabel(item.origin)} · {plural(item.count, 'time')}
                  {item.mergeRequests.length
                    ? ` · in ${item.mergeRequests.map((id) => `!${id}`).join(', ')}`
                    : ''}
                  {item.anchor.heading ? ` · under ${item.anchor.heading}` : ''}
                </span>
                {view.canManage ? (
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onPress={() => accept(item.id, item.insert, item.anchor.afterLine)}
                    >
                      Accept
                    </Button>
                    <Button size="sm" onPress={() => reject(item.id)}>
                      Reject
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No suggestions waiting.</p>
        )}
      </Panel>
    </div>
  )
}

function DefaultsSection({ repo, mutations }: { repo: RepoRef; mutations: Mutations }) {
  const defaults = useReviewDefaults(repo)
  if (defaults.isError) return <ErrorState error={defaults.error} />
  if (!defaults.data) return <Placeholder className="h-64" />
  const data = defaults.data
  const set = (input: { id: string; on: boolean } | { allOn: true }) =>
    mutations.setDefault.mutate(input, { onError: (error) => notify.error(messageOf(error)) })
  return (
    <Panel
      variant="flush"
      title="Holtkeeper defaults"
      description={`${data.core} ${data.on} of ${data.total} items on.`}
    >
      <div className="flex flex-col gap-4">
        {data.groups.map((group) => (
          <div key={group.id} className="flex flex-col gap-2">
            <h4 className="text-sm font-medium">{group.label}</h4>
            {group.items.map((item) => (
              <Switch
                key={item.id}
                label={item.label}
                {...(item.off?.reason && { description: `Off: ${item.off.reason}` })}
                isSelected={item.on}
                isDisabled={!data.canManage}
                onChange={(on) => set({ id: item.id, on })}
              />
            ))}
          </div>
        ))}
        {data.canManage && data.on < data.total ? (
          <div>
            <Button onPress={() => set({ allOn: true })}>Turn all on</Button>
          </div>
        ) : null}
      </div>
    </Panel>
  )
}

function EffectiveSection({ repo }: { repo: RepoRef }) {
  const [filesText, setFilesText] = useState('')
  const files = parseFiles(filesText)
  const effective = useEffectiveReviewRules(repo, files)
  return (
    <Panel
      variant="flush"
      title="What the bot reads"
      description="The rules block of a review, for the changed files you name."
    >
      <div className="flex flex-col gap-3">
        <TextField
          label="Changed files"
          value={filesText}
          onChange={setFilesText}
          placeholder="src/api/widget.ts, docs/guide.md"
          mono
        />
        {effective.isError ? <ErrorState error={effective.error} /> : null}
        {effective.data ? (
          <>
            <ul className="list-disc pl-4 text-sm text-muted">
              {effective.data.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-1.5">
              {effective.data.order.map((source) => (
                <Tag
                  key={`${source.position}:${source.label}:${source.line ?? ''}`}
                  tone={
                    source.cut || (source.status && source.status !== 'ok') ? 'warning' : 'default'
                  }
                  mono
                >
                  {source.label}
                  {source.cut ? ' (cut)' : ''}
                  {source.status && source.status !== 'ok' ? ` (${source.status})` : ''}
                </Tag>
              ))}
            </div>
            {effective.data.warnings.length ? (
              <Notice tone="warning" title="Warnings">
                <ul className="list-disc pl-4">
                  {effective.data.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            {effective.data.text ? (
              <pre className={preClass}>{effective.data.text}</pre>
            ) : (
              <p className="text-sm text-muted">The bot gets no rules for these files.</p>
            )}
          </>
        ) : effective.isPending ? (
          <Placeholder className="h-32" />
        ) : null}
      </div>
    </Panel>
  )
}

function NumberField({
  label,
  value,
  onChange,
  error,
  isDisabled,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  error: string | undefined
  isDisabled: boolean
}) {
  return (
    <TextField
      label={label}
      value={value}
      onChange={onChange}
      mono
      className="w-36"
      isDisabled={isDisabled}
      {...(error ? { error } : {})}
    />
  )
}

function ImagesSection({ view }: { view: ReviewRulesPageView }) {
  const [form, setForm] = useState<AssetsForm>(() => assetsFormOf(view.assets))
  const settings = useSettingMutations()
  const client = useQueryClient()
  const refresh = (message: string) => {
    notify.success(message)
    void client.invalidateQueries({ queryKey: ['review-rules'] })
  }
  const result = assetsValueOf(form)
  const problems = 'problems' in result ? result.problems : {}
  const locked = !view.canManage
  const patch = <K extends keyof AssetsForm>(key: K, value: AssetsForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }))
  const save = () =>
    'value' in result &&
    settings.put.mutate(
      {
        ...(view.assetsSettingId ? { id: view.assetsSettingId } : {}),
        key: 'review.assets',
        scope: { repos: [view.repo] },
        value: result.value,
      },
      {
        onSuccess: () => refresh('Image checks saved'),
        onError: (error) => notify.error('Not saved', messageOf(error)),
      },
    )
  return (
    <Panel
      variant="flush"
      title="Image checks"
      description="Checks of added or changed images in merge request reviews."
      actions={
        view.assetsInherited ? (
          <Tag>Inherits the organization default</Tag>
        ) : (
          <Tag tone="info">Set for this repository</Tag>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <Switch
          label="Check images"
          isSelected={form.enabled}
          onChange={(on) => patch('enabled', on)}
          isDisabled={locked}
        />
        <div className="flex flex-wrap items-end gap-3">
          <Switch
            label="Oversized files"
            isSelected={form.oversized.enabled}
            onChange={(on) => patch('oversized', { ...form.oversized, enabled: on })}
            isDisabled={locked}
          />
          <NumberField
            label="Warn above KB"
            value={form.oversized.warnKb}
            onChange={(warnKb) => patch('oversized', { ...form.oversized, warnKb })}
            error={problems['oversized.warnKb']}
            isDisabled={locked}
          />
          <NumberField
            label="Error above KB"
            value={form.oversized.errorKb}
            onChange={(errorKb) => patch('oversized', { ...form.oversized, errorKb })}
            error={problems['oversized.errorKb']}
            isDisabled={locked}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Switch
            label="Large dimensions"
            isSelected={form.dimensions.enabled}
            onChange={(on) => patch('dimensions', { ...form.dimensions, enabled: on })}
            isDisabled={locked}
          />
          <NumberField
            label="Max pixels"
            value={form.dimensions.maxPx}
            onChange={(maxPx) => patch('dimensions', { ...form.dimensions, maxPx })}
            error={problems['dimensions.maxPx']}
            isDisabled={locked}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <Switch
            label="Legacy formats"
            isSelected={form.legacyFormat.enabled}
            onChange={(on) => patch('legacyFormat', { ...form.legacyFormat, enabled: on })}
            isDisabled={locked}
          />
          <NumberField
            label="Min saving %"
            value={form.legacyFormat.minSavingPct}
            onChange={(minSavingPct) =>
              patch('legacyFormat', { ...form.legacyFormat, minSavingPct })
            }
            error={problems['legacyFormat.minSavingPct']}
            isDisabled={locked}
          />
          <NumberField
            label="Min bytes"
            value={form.legacyFormat.minBytes}
            onChange={(minBytes) => patch('legacyFormat', { ...form.legacyFormat, minBytes })}
            error={problems['legacyFormat.minBytes']}
            isDisabled={locked}
          />
        </div>
        <Switch
          label="Could be SVG"
          isSelected={form.couldBeSvg.enabled}
          onChange={(on) => patch('couldBeSvg', { enabled: on })}
          isDisabled={locked}
        />
        <TagInput
          label="Never check"
          values={form.ignore}
          onChange={(ignore) => patch('ignore', ignore)}
          placeholder="fixtures/**"
          isDisabled={locked}
        />
        {view.canManage ? (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              isDisabled={!('value' in result)}
              isPending={settings.put.isPending}
              onPress={save}
            >
              Save for this repository
            </Button>
            {view.assetsSettingId ? (
              <Button
                size="sm"
                variant="ghost"
                isPending={settings.remove.isPending}
                onPress={() =>
                  view.assetsSettingId &&
                  settings.remove.mutate(view.assetsSettingId, {
                    onSuccess: () => refresh('Back to the organization default'),
                    onError: (error) => notify.error('Not reset', messageOf(error)),
                  })
                }
              >
                Reset to default
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Panel>
  )
}

function TryMessage({ repo }: { repo: string }) {
  const [message, setMessage] = useState('')
  const [branch, setBranch] = useState('')
  const check = useCheckCommitConventions()
  const result: CommitConventionsCheckResult | undefined = check.data
  const reset = () => check.reset()
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line px-3 py-2.5">
      <div className="flex flex-wrap items-end gap-2">
        <TextField
          label="Try a message"
          value={message}
          onChange={(next) => {
            setMessage(next)
            reset()
          }}
          mono
          placeholder="feat(widget): [ABC-123] add the round shape"
          className="min-w-64 flex-1"
        />
        <TextField
          label="Branch"
          value={branch}
          onChange={(next) => {
            setBranch(next)
            reset()
          }}
          mono
          placeholder="feature/ABC-123-round-widget"
          className="w-64"
        />
        <Button
          size="sm"
          isDisabled={(!message.trim() && !branch.trim()) || check.isPending}
          onPress={() =>
            check.mutate({
              repo,
              ...(message.trim() ? { message } : {}),
              ...(branch.trim() ? { branch } : {}),
            })
          }
        >
          Check
        </Button>
      </div>
      {check.isError ? <span className="text-xs text-danger">{messageOf(check.error)}</span> : null}
      {result ? (
        result.problems.length ? (
          <ul className="flex flex-col gap-0.5 text-xs">
            {result.problems.map((problem) => (
              <li key={`${problem.target}:${problem.rule}:${problem.message}`}>
                <Tag tone={problem.severity === 'error' ? 'danger' : 'warning'}>
                  {problem.severity === 'error' ? 'Fails' : 'Unusual'}
                </Tag>{' '}
                {problem.message}
              </li>
            ))}
          </ul>
        ) : (
          <span className="text-xs text-success">Passes every known rule.</span>
        )
      ) : null}
    </div>
  )
}

function CommitsSection({ repo }: { repo: RepoRef }) {
  const query = useCommitConventions(repo)
  const conventions: ReviewRulesConventions | null | undefined = query.data
  return (
    <Panel
      variant="flush"
      title="Commit conventions"
      description="Derived from the default branch history and the forge's push rules; nothing to edit here."
    >
      <div className="flex flex-col gap-3">
        {conventions ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              {conventions.historyCommits !== undefined ? (
                <Tag>History: {plural(conventions.historyCommits, 'commit')}</Tag>
              ) : null}
              <Tag tone={conventions.pushRules === 'denied' ? 'warning' : 'default'}>
                {pushRulesLabel(conventions.pushRules)}
              </Tag>
            </div>
            {conventions.text ? (
              <Markdown text={conventions.text} className="text-[12.5px]" />
            ) : (
              <p className="text-sm text-muted">No conventions found.</p>
            )}
          </>
        ) : (
          <p className="text-sm text-muted">Not derived yet.</p>
        )}
        <TryMessage repo={`${repo.forge}:${repo.path}`} />
      </div>
    </Panel>
  )
}

/**
 * The hub's Rules tab: the repository's rules page with its includes and suggestions, Holtkeeper
 * defaults, what the bot reads, image checks, derived commit conventions, the automatic review
 * mode and auto-approve, one area at a time (`section`). Write controls show only with
 * `canManage`.
 */
export function RulesTab({
  repo,
  section,
  onSection,
}: {
  repo: RepoRef
  section?: string
  onSection: (section: RulesSection) => void
}) {
  const view = useRulesPage(repo)
  const mutations = useReviewRuleMutations(repo)
  const current = pickRulesSection(section)
  if (view.isError) return <ErrorState error={view.error} />
  if (!view.data) return <Placeholder className="h-64" />
  const data = view.data
  return (
    <div className="flex flex-col gap-4">
      <Segmented
        aria-label="Rules areas"
        options={rulesSections.map(({ id, label }) => ({
          id,
          label:
            id === 'page' && data.suggestions.length
              ? `${label} (${data.suggestions.length})`
              : label,
        }))}
        value={current}
        onChange={onSection}
      />
      {current === 'page' ? (
        <PageSection key={`${data.version}:${data.text}`} view={data} mutations={mutations} />
      ) : null}
      {current === 'defaults' ? <DefaultsSection repo={repo} mutations={mutations} /> : null}
      {current === 'effective' ? <EffectiveSection repo={repo} /> : null}
      {current === 'assets' ? (
        <ImagesSection key={JSON.stringify(data.assets)} view={data} />
      ) : null}
      {current === 'commits' ? <CommitsSection repo={repo} /> : null}
      {current === 'review' ? <AutomaticReviewCard repo={repo} /> : null}
      {current === 'approvals' ? <AutoApproveCard repo={repo} /> : null}
    </div>
  )
}
