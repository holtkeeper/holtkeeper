import type {
  PageDirectiveView,
  PageSuggestionView,
  RepoRef,
  ReviewRulesPageView,
} from '@holtkeeper/api'
import { type PageBlockId, directiveOfLine, repoPathOf } from '@holtkeeper/rules'
import { ExternalLink, Image, ShieldCheck, X } from 'lucide-react'

import { useRulesPreview } from '../../api/queries.ts'
import { plural, shortSha } from '../../lib/format.ts'
import { includeStatusText, previewSlice, suggestionSourceText } from '../../lib/review-rules.ts'
import { Button, Markdown, Placeholder, Tag } from '../../ui/index.ts'
import { appliesToOf, localKindOf } from './editor/page-lines.ts'

/** What the picker knew about a file it inserted, for the card until the page is saved. */
export interface PickedInfo {
  rules?: number | undefined
  appliesTo?: string | undefined
  group?: string | undefined
}

const nameOf = (repo: string) => repoPathOf(repo).split('/').at(-1) ?? repo
const groupOf = (repo: string) => repoPathOf(repo).split('/').slice(0, -1).join(' / ')
const refLabel = (ref: string) => (/^[0-9a-f]{40}$/.test(ref) ? shortSha(ref) : ref)

function RemoveButton({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      isIconOnly
      aria-label={`Remove ${label} from the page`}
      onPress={onRemove}
    >
      <X className="size-3.5" />
    </Button>
  )
}

function IncludePreview({ repo, raw, owner }: { repo: RepoRef; raw: string; owner: string }) {
  const preview = useRulesPreview(repo, raw.trim())
  if (preview.isPending) return <Placeholder className="h-20" />
  if (preview.isError || !preview.data)
    return <p className="text-xs text-muted">The preview could not be loaded.</p>
  const data = preview.data
  const problem = includeStatusText(data.status)
  if (problem) return <p className="text-xs text-warning">{problem}</p>
  const { shown, moreRules } = previewSlice(data.text)
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-2">
      <p className="text-xs text-muted">
        Read-only preview of the file as the bot gets it.{' '}
        {data.url ? (
          <a
            href={data.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-foreground hover:underline"
          >
            Open in {owner}
            <ExternalLink className="size-3" />
          </a>
        ) : null}
      </p>
      {shown.trim() ? (
        <Markdown text={shown} className="text-[12.5px]" />
      ) : (
        <p className="text-xs text-muted">The file is empty.</p>
      )}
      {moreRules ? <p className="text-xs text-muted">+ {plural(moreRules, 'more rule')}</p> : null}
    </div>
  )
}

const blockText: Record<PageBlockId, { title: string; detail: string }> = {
  defaults: {
    title: 'Holtkeeper defaults',
    detail: 'General review practice: correctness, tests, dependencies, Go, tickets',
  },
  'image-checks': { title: 'Image checks', detail: 'Size, dimensions, format, could be an SVG' },
}

function BlockCard({
  block,
  counter,
  onOpen,
  onRemove,
}: {
  block: PageBlockId
  counter: string
  onOpen: () => void
  onRemove?: (() => void) | undefined
}) {
  const text = blockText[block]
  const Icon = block === 'defaults' ? ShieldCheck : Image
  return (
    <div role="group" aria-label={text.title} className="flex items-stretch gap-1">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl border border-line-strong bg-raise px-3 py-2.5 text-left hover:border-accent focus-visible:outline-2 focus-visible:outline-focus"
      >
        <Icon className={`size-4 shrink-0 ${block === 'defaults' ? 'text-info' : 'text-muted'}`} />
        <span className="text-[13px] font-semibold">{text.title}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{text.detail}</span>
        <Tag tone={counter === 'Off' ? 'default' : 'info'}>{counter}</Tag>
      </button>
      {onRemove ? <RemoveButton label={text.title} onRemove={onRemove} /> : null}
    </div>
  )
}

/**
 * The card an include or block line of the rules page is drawn as: a block opens its panel; an
 * include shows where it comes from, how many rules it has, a warning when it cannot be read, and
 * a read-only preview of what the bot gets (Show/Hide). Lines saved before carry the server's
 * `info`; new ones show what the picker knew until the next save.
 */
export function DirectiveCard({
  raw,
  repo,
  view,
  info,
  picked,
  expanded,
  onToggle,
  onOpenBlock,
  onRemove,
}: {
  raw: string
  repo: RepoRef
  view: Pick<ReviewRulesPageView, 'defaults' | 'imageChecks' | 'defaultBranch'>
  info: PageDirectiveView | undefined
  picked: PickedInfo | undefined
  expanded: boolean
  onToggle: () => void
  onOpenBlock: (block: PageBlockId) => void
  onRemove?: (() => void) | undefined
}) {
  const target = directiveOfLine(raw)
  if (!target) return <span className="mono text-xs">{raw}</span>
  if ('block' in target) {
    const counter =
      target.block === 'defaults'
        ? `${view.defaults.on} of ${view.defaults.total} on`
        : view.imageChecks.enabled
          ? `${view.imageChecks.on} of ${view.imageChecks.total} on`
          : 'Off'
    return (
      <BlockCard
        block={target.block}
        counter={counter}
        onOpen={() => onOpenBlock(target.block)}
        onRemove={onRemove}
      />
    )
  }
  const rules = info?.rules ?? picked?.rules
  const rulesText = rules === undefined ? [] : [plural(rules, 'rule')]
  const branch = info?.ref ?? view.defaultBranch
  let title: string
  let owner: string
  let parts: string[]
  let other = false
  let compact = false
  if (target.kind === 'local') {
    title = `@${target.path}`
    owner = 'this repository'
    const kind =
      info?.kind === 'block' || info?.kind === 'page'
        ? 'doc'
        : (info?.kind ?? localKindOf(target.path))
    compact = kind !== 'review'
    parts =
      kind === 'review'
        ? [`This repository${branch ? `, branch ${refLabel(branch)}` : ''}`, ...rulesText]
        : kind === 'nested-review'
          ? [
              `for ${info?.appliesTo ?? picked?.appliesTo ?? appliesToOf(target.path)}`,
              ...rulesText,
            ]
          : kind === 'context'
            ? ['background only']
            : ['document']
  } else {
    other = true
    const name = nameOf(target.repo)
    owner = name
    const group = info?.group?.replaceAll('/', ' / ') ?? picked?.group ?? groupOf(target.repo)
    const where = `${group ? `${group} / ` : ''}${name}`
    if (target.kind === 'remote') {
      title = `@${name}/${target.path}`
      parts = [`${where}${info?.ref ? `, ${refLabel(info.ref)}` : ''}`, ...rulesText]
    } else {
      title = `${name} rules page`
      parts = [where, ...rulesText]
    }
  }
  const problem = info ? includeStatusText(info.status, branch && refLabel(branch)) : undefined
  const canPreview = info?.canPreview ?? true
  return (
    <div
      role="group"
      aria-label={title}
      className={`flex flex-col gap-2 rounded-xl border px-3 ${compact ? 'py-1.5' : 'py-2'} ${
        problem ? 'border-warning bg-warning-soft' : 'border-line bg-raise'
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="mono text-[12.5px] font-medium text-info">{title}</span>
        {other ? <Tag tone="info">other repository</Tag> : null}
        <span className="text-xs text-muted">{parts.join(' · ')}</span>
        {!info ? <span className="text-xs text-dim">checked when you save</span> : null}
        <span className="ml-auto flex items-center gap-1">
          {canPreview ? (
            <Button size="sm" variant="ghost" onPress={onToggle}>
              {expanded ? 'Hide' : 'Show'}
            </Button>
          ) : null}
          {info?.url && !expanded ? (
            <a
              href={info.url}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${title} in ${owner}`}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:bg-chip hover:text-foreground"
            >
              <ExternalLink className="size-3.5" />
            </a>
          ) : null}
          {onRemove ? <RemoveButton label={title} onRemove={onRemove} /> : null}
        </span>
      </div>
      {problem ? <p className="text-xs text-warning">{problem}</p> : null}
      {expanded ? <IncludePreview repo={repo} raw={raw} owner={owner} /> : null}
    </div>
  )
}

/**
 * A suggestion drawn after the line it belongs to: the suggested line as an added diff line,
 * where it comes from, the quoted reply that led to it, and Accept / Reject for maintainers.
 */
export function SuggestionCard({
  item,
  canManage,
  onAccept,
  onReject,
  isRejecting,
}: {
  item: PageSuggestionView
  canManage: boolean
  onAccept: () => void
  onReject: () => void
  isRejecting: boolean
}) {
  return (
    <div
      role="group"
      aria-label={`Suggestion: ${item.text}`}
      data-suggestion={item.id}
      className="flex flex-col gap-2 rounded-xl border border-warning bg-warning-soft px-3 py-2.5"
    >
      <p className="text-xs">
        <span className="font-semibold text-warning">Suggested line</span>{' '}
        <span className="text-muted">· {suggestionSourceText(item)}</span>
      </p>
      <p className="mono rounded-md bg-success-soft px-2 py-1 text-[12.5px] text-success">
        + {item.text}
      </p>
      {item.quote ? (
        <blockquote className="border-l-2 border-line-strong pl-2 text-xs text-muted">
          “{item.quote.excerpt}”
          {item.quote.mergeRequest ? (
            item.quote.noteUrl ? (
              <>
                {' '}
                ·{' '}
                <a
                  href={item.quote.noteUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="hover:underline"
                >
                  in !{item.quote.mergeRequest}
                </a>
              </>
            ) : (
              ` · in !${item.quote.mergeRequest}`
            )
          ) : null}
        </blockquote>
      ) : null}
      {canManage ? (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="primary"
            onPress={onAccept}
            aria-label={`Accept suggestion: ${item.text}`}
          >
            Accept
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={onReject}
            isPending={isRejecting}
            aria-label={`Reject suggestion: ${item.text}`}
          >
            Reject
          </Button>
        </div>
      ) : null}
    </div>
  )
}
