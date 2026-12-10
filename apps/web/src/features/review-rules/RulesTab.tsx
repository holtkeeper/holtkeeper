import type {
  CommitConventionsCheckResult,
  RepoRef,
  ReviewDraftState,
  ReviewProposal,
  ReviewRulesView,
} from '@holtkeeper/api'
import { textDiff } from '@holtkeeper/changes'
import { useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Link2, Sparkles, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { ApiError, messageOf } from '../../api/client.ts'
import {
  useEffectiveReviewRules,
  useRepos,
  useReviewDraft,
  useReviewHistory,
  useReviewProposals,
  useReviewRuleMutations,
  useReviewRules,
  useSettingMutations,
} from '../../api/queries.ts'
import { useCheckCommitConventions } from '../../api/settings-analyzers.ts'
import { formatRelative, plural } from '../../lib/format.ts'
import { repoKey } from '../../lib/repo.ts'
import {
  type AssetsForm,
  type LinkChoice,
  type RulesSection,
  assetsFormOf,
  assetsValueOf,
  draftStep,
  linkSourceLabel,
  linkSourceOf,
  ownSourceOf,
  parseFiles,
  pickRulesSection,
  proposalCounts,
  proposalOriginLabel,
  pushRulesLabel,
  reviewMdMode,
  rulesSections,
} from '../../lib/review-rules.ts'
import {
  Button,
  Checkbox,
  ConfirmDialog,
  CopyButton,
  Dialog,
  EmptyState,
  ErrorState,
  Markdown,
  Notice,
  Panel,
  Placeholder,
  Segmented,
  Select,
  Switch,
  Tag,
  TagInput,
  TextField,
  notify,
} from '../../ui/index.ts'
import { FileDiffView } from '../reports/blocks/DiffView.tsx'
import { AutoApproveCard } from './AutoApproveCard.tsx'
import { AutomaticReviewCard } from './AutomaticReviewCard.tsx'

const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409

const preClass =
  'mono max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-raise p-3 text-xs'

type Mutations = ReturnType<typeof useReviewRuleMutations>

/** The text the bot reads as root REVIEW.md: the virtual file when used, else the repository's. */
const currentText = (view: ReviewRulesView) =>
  view.reviewMd === 'virtual'
    ? (view.virtual?.text ?? '')
    : view.reviewMd === 'repo'
      ? (view.realFile?.text ?? '')
      : ''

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

function VirtualEditor({
  repo,
  view,
  mutations,
}: {
  repo: RepoRef
  view: ReviewRulesView
  mutations: Mutations
}) {
  const [text, setText] = useState(view.virtual?.text ?? '')
  const [stopping, setStopping] = useState(false)
  const history = useReviewHistory(repo)
  const save = (next: string) =>
    mutations.putVirtual.mutate(
      { text: next, ...(view.virtual ? { expectedVersion: view.virtual.version } : {}) },
      {
        onSuccess: (file) => {
          setText(file.text)
          notify.success('REVIEW.md saved', `Version ${file.version}`)
        },
        onError: (error) =>
          notify.error(
            isConflict(error) ? 'Changed meanwhile' : 'Not saved',
            isConflict(error)
              ? 'Someone saved a newer version. Reload the tab and apply your edit again.'
              : messageOf(error),
          ),
      },
    )
  return (
    <div className="flex flex-col gap-3">
      <TextField
        label="Virtual REVIEW.md"
        value={text}
        onChange={setText}
        multiline
        rows={16}
        mono
        isDisabled={!view.canManage}
      />
      {view.canManage ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            isDisabled={text === (view.virtual?.text ?? '')}
            isPending={mutations.putVirtual.isPending}
            onPress={() => save(text)}
          >
            Save
          </Button>
          {view.virtual ? (
            <span className="text-xs text-muted">
              Version {view.virtual.version} · {formatRelative(view.virtual.updatedAt)}
            </span>
          ) : null}
          <span className="flex-1" />
          {view.realFile ? (
            <Button size="sm" variant="ghost" onPress={() => setStopping(true)}>
              Stop using the virtual file
            </Button>
          ) : null}
        </div>
      ) : null}
      {history.data?.revisions.length ? (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-[11.5px] font-medium text-muted">History</h3>
          <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
            {history.data.revisions.map((revision) => (
              <li key={revision.version} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                <span className="mono">v{revision.version}</span>
                <span className="text-muted">{formatRelative(revision.at)}</span>
                {revision.note ? (
                  <span className="truncate text-muted">{revision.note}</span>
                ) : null}
                <span className="flex-1" />
                {view.canManage && revision.version !== view.virtual?.version ? (
                  <Button size="sm" variant="ghost" onPress={() => setText(revision.text)}>
                    Restore
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ConfirmDialog
        isOpen={stopping}
        onOpenChange={setStopping}
        title="Stop using the virtual file?"
        confirmLabel="Use the repository file"
        isPending={mutations.setMode.isPending}
        onConfirm={() =>
          mutations.setMode.mutate(
            { useVirtual: false },
            {
              onSuccess: () => setStopping(false),
              onError: (error) => notify.error('Not changed', messageOf(error)),
            },
          )
        }
      >
        The review bot reads the repository&apos;s REVIEW.md again. The virtual file and its history
        stay, so you can switch back.
      </ConfirmDialog>
    </div>
  )
}

function ReviewMdSection({
  repo,
  view,
  mutations,
}: {
  repo: RepoRef
  view: ReviewRulesView
  mutations: Mutations
}) {
  const [switching, setSwitching] = useState(false)
  const mode = reviewMdMode(view)
  const start = (seedFromRepo: boolean) =>
    mutations.setMode.mutate(
      { useVirtual: true, seedFromRepo },
      {
        onSuccess: () => setSwitching(false),
        onError: (error) => notify.error('Not changed', messageOf(error)),
      },
    )
  return (
    <Panel
      variant="flush"
      title="REVIEW.md"
      description={mode.detail}
      actions={<Tag tone={mode.tone}>{mode.label}</Tag>}
    >
      {view.reviewMd === 'virtual' || view.useVirtual ? (
        <VirtualEditor
          key={view.virtual?.version ?? 0}
          repo={repo}
          view={view}
          mutations={mutations}
        />
      ) : view.realFile ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ForgeLink url={view.realFile.url}>{view.realFile.path}</ForgeLink>
            <span className="flex-1" />
            {view.canManage ? (
              <Button size="sm" variant="secondary" onPress={() => setSwitching(true)}>
                Switch to the virtual file
              </Button>
            ) : null}
          </div>
          <div className="rounded-xl border border-line p-3">
            <Markdown text={view.realFile.text} className="text-[12.5px]" />
          </div>
        </div>
      ) : (
        <EmptyState
          title="No REVIEW.md yet"
          description="Add a REVIEW.md to the repository's default branch, or keep one in Holtkeeper as a virtual file. Either way the bot reads it in every review."
          {...(view.canManage
            ? {
                action: (
                  <Button size="sm" variant="primary" onPress={() => start(false)}>
                    Start a virtual file
                  </Button>
                ),
              }
            : {})}
        />
      )}
      <ConfirmDialog
        isOpen={switching}
        onOpenChange={setSwitching}
        title="Switch to the virtual file?"
        confirmLabel="Switch"
        isPending={mutations.setMode.isPending}
        onConfirm={() => start(true)}
      >
        The virtual file starts as a copy of the repository&apos;s REVIEW.md and the bot reads it
        instead. Nested REVIEW.md files in folders keep applying.
      </ConfirmDialog>
    </Panel>
  )
}

function SourcesSection({ repo, view }: { repo: RepoRef; view: ReviewRulesView }) {
  const [filesText, setFilesText] = useState('')
  const files = parseFiles(filesText)
  const effective = useEffectiveReviewRules(repo, files)
  return (
    <div className="flex flex-col gap-5">
      <Panel
        variant="flush"
        title="Nested REVIEW.md"
        description="Apply to changes inside their folder."
      >
        {view.nested.length ? (
          <ul className="flex flex-col gap-1">
            {view.nested.map((file) => (
              <li key={file.path}>
                <ForgeLink url={file.url}>{file.path}</ForgeLink>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">None.</p>
        )}
      </Panel>
      <Panel
        variant="flush"
        title="Context files"
        description="AGENTS.md, CLAUDE.md and similar files the bot reads after REVIEW.md, budget allowing."
      >
        {view.context.length ? (
          <ul className="flex flex-col gap-1">
            {view.context.map((file) => (
              <li key={file.path}>
                <ForgeLink url={file.url}>{file.path}</ForgeLink>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">None.</p>
        )}
      </Panel>
      <Panel
        variant="flush"
        title="What the bot gets"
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
              <div className="flex flex-wrap gap-1.5">
                {effective.data.sources.map((source) => (
                  <Tag key={source.label} tone={source.cut ? 'warning' : 'default'} mono>
                    {source.label}
                    {source.cut ? ' (cut)' : ''}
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
    </div>
  )
}

function BulkLinkDialog({
  view,
  repoOptions,
  isOpen,
  onOpenChange,
  mutations,
}: {
  view: ReviewRulesView
  repoOptions: readonly string[]
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  mutations: Mutations
}) {
  const [selected, setSelected] = useState<string[]>([])
  const source = ownSourceOf(view)
  const result = mutations.bulkLink.data
  const choices = repoOptions.filter((key) => key !== view.repo)
  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title="Link this file to repositories"
      description={source ? `Their reviews also read ${linkSourceLabel(source)}.` : undefined}
      footer={
        <Button
          variant="primary"
          isDisabled={!source || !selected.length}
          isPending={mutations.bulkLink.isPending}
          onPress={() =>
            source &&
            mutations.bulkLink.mutate(
              { source, repos: selected },
              { onError: (error) => notify.error('Not linked', messageOf(error)) },
            )
          }
        >
          Link to {plural(selected.length, 'repository', 'repositories')}
        </Button>
      }
    >
      <TagInput
        label="Repositories"
        values={selected}
        onChange={setSelected}
        suggestions={choices}
        validate={(value) => (choices.includes(value) ? undefined : 'Pick a known repository')}
        placeholder="work:shapes/square"
      />
      {result ? (
        <Notice
          tone={result.skipped.length ? 'warning' : 'success'}
          title={`Linked to ${plural(result.linked.length, 'repository', 'repositories')}`}
        >
          {result.skipped.length ? (
            <ul className="list-disc pl-4">
              {result.skipped.map((skip) => (
                <li key={skip.repo}>
                  <span className="mono">{skip.repo}</span>: {skip.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </Notice>
      ) : null}
    </Dialog>
  )
}

function LinksSection({ view, mutations }: { view: ReviewRulesView; mutations: Mutations }) {
  const repos = useRepos()
  const repoOptions = (repos.data?.repos ?? []).map((row) => repoKey(row.repo))
  const [sourceRepo, setSourceRepo] = useState<string>()
  const [choice, setChoice] = useState<LinkChoice>('review-md')
  const [path, setPath] = useState('')
  const [bulk, setBulk] = useState(false)
  const source = linkSourceOf(sourceRepo, choice, path)
  return (
    <div className="flex flex-col gap-5">
      <Panel
        variant="flush"
        title="Linked files"
        description="Review files of other repositories this repository's reviews also read, after its own REVIEW.md."
        actions={
          view.canManage && ownSourceOf(view) ? (
            <Button size="sm" variant="secondary" onPress={() => setBulk(true)}>
              <Link2 className="size-3.5" />
              Link this file to repositories…
            </Button>
          ) : null
        }
      >
        {view.links.length ? (
          <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
            {view.links.map((link) => (
              <li key={link.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-sm">
                <ForgeLink url={link.url}>{linkSourceLabel(link.source)}</ForgeLink>
                <Tag tone={link.status === 'ok' ? 'success' : 'warning'}>{link.status}</Tag>
                <span className="flex-1" />
                {view.canManage ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    aria-label={`Remove ${linkSourceLabel(link.source)}`}
                    onPress={() =>
                      mutations.removeLink.mutate(link.id, {
                        onError: (error) => notify.error('Not removed', messageOf(error)),
                      })
                    }
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No linked files.</p>
        )}
        {view.canManage ? (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <Select
              label="Repository"
              options={repoOptions.map((key) => ({ id: key, label: key }))}
              value={sourceRepo}
              onChange={setSourceRepo}
              className="w-64"
            />
            <Segmented
              aria-label="Which file"
              options={[
                { id: 'review-md', label: 'Its REVIEW.md' },
                { id: 'virtual', label: 'Its virtual file' },
                { id: 'path', label: 'Another file' },
              ]}
              value={choice}
              onChange={setChoice}
            />
            {choice === 'path' ? (
              <TextField
                label="Path"
                value={path}
                onChange={setPath}
                mono
                placeholder="docs/review.md"
              />
            ) : null}
            <Button
              size="sm"
              variant="primary"
              isDisabled={!source}
              isPending={mutations.addLink.isPending}
              onPress={() =>
                source &&
                mutations.addLink.mutate(source, {
                  onSuccess: () => setPath(''),
                  onError: (error) => notify.error('Not linked', messageOf(error)),
                })
              }
            >
              Link
            </Button>
          </div>
        ) : null}
      </Panel>
      <Panel
        variant="flush"
        title="Linked by"
        description="Repositories whose reviews read this repository's file."
      >
        {view.linkedBy.length ? (
          <ul className="flex flex-col gap-1">
            {view.linkedBy.map((link) => (
              <li key={link.id} className="mono text-xs">
                {link.repo}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No repository links it.</p>
        )}
      </Panel>
      <BulkLinkDialog
        view={view}
        repoOptions={repoOptions}
        isOpen={bulk}
        onOpenChange={setBulk}
        mutations={mutations}
      />
    </div>
  )
}

function ProposalRow({
  proposal,
  selected,
  onSelect,
  selectable,
}: {
  proposal: ReviewProposal
  selected: boolean
  onSelect: (selected: boolean) => void
  selectable: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <li className="flex flex-col gap-1.5 px-3 py-2 text-[12.5px]">
      <div className="flex flex-wrap items-start gap-2">
        {selectable ? (
          <Checkbox
            label={<span className="sr-only">Select</span>}
            isSelected={selected}
            onChange={onSelect}
          />
        ) : null}
        <span className="min-w-0 flex-1">{proposal.text}</span>
        <Tag>{proposalOriginLabel(proposal.origin)}</Tag>
        {proposal.count > 1 ? <Tag tone="info">×{proposal.count}</Tag> : null}
        <span className="text-xs text-muted">{formatRelative(proposal.updatedAt)}</span>
        {proposal.evidence.length ? (
          <Button size="sm" variant="ghost" onPress={() => setOpen((value) => !value)}>
            {open ? 'Hide' : 'Evidence'}
          </Button>
        ) : null}
      </div>
      {open ? (
        <ul className="flex flex-col gap-1 pl-6 text-xs text-muted">
          {proposal.evidence.map((item) => (
            <li key={`${item.at}:${item.noteUrl ?? item.mergeRequest ?? ''}`}>
              {item.noteUrl ? (
                <a href={item.noteUrl} target="_blank" rel="noreferrer" className="hover:underline">
                  {item.mergeRequest ? `!${item.mergeRequest}` : 'Comment'}
                </a>
              ) : item.mergeRequest ? (
                `!${item.mergeRequest}`
              ) : null}
              {item.findingTitle ? ` · ${item.findingTitle}` : ''}
              {item.path ? <span className="mono"> · {item.path}</span> : null}
              {item.excerpt ? ` · “${item.excerpt}”` : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

const failed = (error: unknown) =>
  notify.error(
    isConflict(error) ? 'Changed meanwhile' : 'Not applied',
    isConflict(error)
      ? 'REVIEW.md changed since the draft started. Draft again.'
      : messageOf(error),
  )

function DraftReview({
  view,
  draft,
  mutations,
}: {
  view: ReviewRulesView
  draft: Extract<ReviewDraftState, { status: 'done' }>
  mutations: Mutations
}) {
  const before = currentText(view)
  const [text, setText] = useState(draft.text)
  const diff = textDiff('REVIEW.md', before, text)
  const done = () =>
    notify.success('REVIEW.md updated', plural(draft.proposalIds.length, 'suggestion') + ' applied')
  const apply = (baseVersion: number | undefined) =>
    mutations.apply.mutate(
      {
        text,
        proposalIds: draft.proposalIds,
        ...(baseVersion === undefined ? {} : { baseVersion }),
      },
      { onSuccess: done, onError: failed },
    )
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'REVIEW.md'
    anchor.click()
    URL.revokeObjectURL(url)
  }
  return (
    <Panel
      variant="flush"
      title="Draft review"
      description="Edit the draft; the diff follows your edits. Holtkeeper never opens a merge request."
    >
      <div className="flex flex-col gap-3">
        {draft.changes.length ? (
          <ul className="flex flex-col gap-1 text-[12.5px]">
            {draft.changes.map((change) => (
              <li key={`${change.kind}:${change.summary}`} className="flex gap-2">
                <Tag
                  tone={
                    change.kind === 'remove' ? 'danger' : change.kind === 'add' ? 'success' : 'info'
                  }
                >
                  {change.kind}
                </Tag>
                <span>{change.summary}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {diff.hunks.length ? (
          <FileDiffView file={diff} mode="split" formatted={false} defaultOpen />
        ) : (
          <p className="text-sm text-muted">The draft matches the current file.</p>
        )}
        <TextField label="Draft" value={text} onChange={setText} multiline rows={14} mono />
        <div className="flex flex-wrap items-center gap-2">
          {view.reviewMd !== 'repo' ? (
            <Button
              variant="primary"
              size="sm"
              isPending={mutations.apply.isPending}
              onPress={() =>
                apply(draft.base.kind === 'virtual' ? draft.base.version : view.virtual?.version)
              }
            >
              Apply
            </Button>
          ) : (
            <>
              <CopyButton text={() => text}>Copy text</CopyButton>
              <Button size="sm" variant="secondary" onPress={download}>
                Download REVIEW.md
              </Button>
              <Button
                size="sm"
                variant="secondary"
                isPending={mutations.setStatus.isPending}
                onPress={() =>
                  mutations.setStatus.mutate(
                    { ids: draft.proposalIds, status: 'applied' },
                    { onSuccess: done, onError: failed },
                  )
                }
              >
                Mark suggestions applied
              </Button>
              <Button
                size="sm"
                variant="primary"
                isPending={mutations.setMode.isPending || mutations.apply.isPending}
                onPress={() =>
                  mutations.setMode.mutate(
                    { useVirtual: true, seedFromRepo: true },
                    { onSuccess: (file) => apply(file.version), onError: failed },
                  )
                }
              >
                Switch to virtual and apply
              </Button>
            </>
          )}
        </div>
      </div>
    </Panel>
  )
}

function SuggestionsSection({
  repo,
  view,
  mutations,
}: {
  repo: RepoRef
  view: ReviewRulesView
  mutations: Mutations
}) {
  const [status, setStatus] = useState<ReviewProposal['status']>('open')
  const [selected, setSelected] = useState<string[]>([])
  const proposals = useReviewProposals(repo, status)
  const draft = useReviewDraft(repo, view.canManage)
  const rows = proposals.data?.proposals ?? []
  const step = draftStep(draft.data)
  const toggle = (id: string, on: boolean) =>
    setSelected((current) => (on ? [...current, id] : current.filter((each) => each !== id)))
  const move = (next: ReviewProposal['status']) =>
    mutations.setStatus.mutate(
      { ids: selected, status: next },
      {
        onSuccess: () => setSelected([]),
        onError: (error) => notify.error('Not changed', messageOf(error)),
      },
    )
  return (
    <div className="flex flex-col gap-5">
      <Panel
        variant="flush"
        title="Suggestions"
        description="Changes to REVIEW.md that dismissed and down-voted findings and the rule miner suggest."
        actions={
          <Segmented
            aria-label="Suggestion status"
            options={[
              { id: 'open', label: 'Waiting' },
              { id: 'dropped', label: 'Dropped' },
              { id: 'applied', label: 'Applied' },
            ]}
            value={status}
            onChange={(next) => {
              setStatus(next)
              setSelected([])
            }}
          />
        }
      >
        {proposals.isError ? <ErrorState error={proposals.error} /> : null}
        {status === 'open' && rows.length ? (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {proposalCounts(rows).map((each) => (
              <Tag key={each.origin}>
                {each.label}: {each.count}
              </Tag>
            ))}
          </div>
        ) : null}
        {rows.length ? (
          <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
            {rows.map((proposal) => (
              <ProposalRow
                key={proposal.id}
                proposal={proposal}
                selectable={view.canManage}
                selected={selected.includes(proposal.id)}
                onSelect={(on) => toggle(proposal.id, on)}
              />
            ))}
          </ul>
        ) : proposals.isPending ? (
          <Placeholder className="h-24" />
        ) : (
          <p className="text-sm text-muted">Nothing here.</p>
        )}
        {view.canManage && selected.length ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted">
              {plural(selected.length, 'selected', 'selected')}
            </span>
            {status === 'open' ? (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  isDisabled={step === 'running'}
                  isPending={mutations.startDraft.isPending}
                  onPress={() =>
                    mutations.startDraft.mutate(selected, {
                      onError: (error) => notify.error('No draft', messageOf(error)),
                    })
                  }
                >
                  <Sparkles className="size-3.5" />
                  Update file
                </Button>
                <Button size="sm" variant="ghost" onPress={() => move('dropped')}>
                  Drop
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" onPress={() => move('open')}>
                Restore
              </Button>
            )}
          </div>
        ) : null}
      </Panel>
      {step === 'running' ? (
        <Notice title="Drafting REVIEW.md">The AI is writing a draft; this takes a minute.</Notice>
      ) : null}
      {draft.data?.status === 'failed' ? (
        <Notice tone="danger" title="The draft failed">
          {draft.data.error}
        </Notice>
      ) : null}
      {draft.data?.status === 'done' ? (
        <DraftReview key={draft.data.text} view={view} draft={draft.data} mutations={mutations} />
      ) : null}
    </div>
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

function ImagesSection({ view }: { view: ReviewRulesView }) {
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

function CommitsSection({ view }: { view: ReviewRulesView }) {
  const conventions = view.conventions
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
        <TryMessage repo={view.repo} />
      </div>
    </Panel>
  )
}

/**
 * The hub's Rules tab: the REVIEW.md the review bot reads (repository or virtual file), nested and
 * context files with the effective rules, linked files, REVIEW.md suggestions with the AI draft,
 * image checks, derived commit conventions and the automatic review mode, one area at a time (`section`). Write controls
 * show only with `canManage`.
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
  const view = useReviewRules(repo)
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
            id === 'suggestions' && data.openProposals ? `${label} (${data.openProposals})` : label,
        }))}
        value={current}
        onChange={onSection}
      />
      {current === 'review-md' ? (
        <ReviewMdSection repo={repo} view={data} mutations={mutations} />
      ) : null}
      {current === 'sources' ? <SourcesSection repo={repo} view={data} /> : null}
      {current === 'links' ? <LinksSection view={data} mutations={mutations} /> : null}
      {current === 'suggestions' ? (
        <SuggestionsSection repo={repo} view={data} mutations={mutations} />
      ) : null}
      {current === 'assets' ? (
        <ImagesSection key={JSON.stringify(data.assets)} view={data} />
      ) : null}
      {current === 'commits' ? <CommitsSection view={data} /> : null}
      {current === 'review' ? <AutomaticReviewCard repo={repo} /> : null}
      {current === 'approvals' ? <AutoApproveCard repo={repo} /> : null}
    </div>
  )
}
