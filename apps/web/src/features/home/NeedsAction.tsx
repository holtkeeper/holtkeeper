import type { HomeAttentionItem, HomeAttentionKind, HomeSeverity } from '@holtkeeper/api'
import {
  ArrowUpRight,
  BookOpen,
  CircleCheck,
  CircleX,
  Clock,
  Lightbulb,
  type LucideIcon,
  Wallet,
  Wrench,
} from 'lucide-react'
import { useState } from 'react'

import { useRetryAttention, useSnoozeMutations } from '../../api/queries.ts'
import { formatRelative, plural } from '../../lib/format.ts'
import {
  type AttentionGrouping,
  attentionKindLabel,
  groupAttention,
  severityLabel,
  severityTone,
  snoozeUntil,
} from '../../lib/home.ts'
import { Button, EmptyState, SegmentedTabs, Tag, buttonClass, notify } from '../../ui/index.ts'
import { HrefLink, Section, onError, repoPath } from './parts.tsx'

const attentionIcons: Record<HomeAttentionKind, LucideIcon> = {
  'job-failures': CircleX,
  'budget-blocked': Wallet,
  'allowlist-expiring': Clock,
  'review-suggestions': Lightbulb,
  'review-setup': Wrench,
  'rules-missing': BookOpen,
}

const severityAccent: Record<HomeSeverity, string> = {
  critical: 'var(--sev-critical)',
  high: 'var(--sev-high)',
  medium: 'var(--sev-medium)',
  low: 'var(--sev-low)',
}

function AttentionRow({ item, now }: { item: HomeAttentionItem; now: Date }) {
  const retry = useRetryAttention()
  const { snooze, unsnooze } = useSnoozeMutations()
  const Icon = attentionIcons[item.kind]
  const repos = item.repos.map((ref) => repoPath(ref.repo))
  const { action } = item
  return (
    <li className="grid grid-cols-[3px_minmax(0,1fr)] items-stretch gap-3 border-t border-line px-3.5 py-2.5 first:border-t-0 sm:grid-cols-[3px_minmax(0,1fr)_auto]">
      <span
        aria-hidden
        className="rounded-full"
        style={{ background: severityAccent[item.severity] }}
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <Tag tone={severityTone[item.severity]}>{severityLabel[item.severity]}</Tag>
          <Icon aria-hidden className="size-3.5 shrink-0 text-muted" />
          <span className="truncate font-medium">{item.title}</span>
          {item.snoozed ? <Tag>Snoozed</Tag> : null}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <span className="truncate" title={item.detail}>
            {attentionKindLabel[item.kind]}
            {item.detail ? ` · ${item.detail}` : ''}
          </span>
          {repos.length ? (
            <span className="mono shrink-0 whitespace-nowrap" title={repos.join(', ')}>
              · {repos[0]}
              {repos.length > 1 ? <span className="text-dim"> +{repos.length - 1}</span> : null}
            </span>
          ) : null}
          <time dateTime={item.at} className="mono shrink-0 whitespace-nowrap text-dim">
            · {formatRelative(item.at, now)}
          </time>
        </div>
      </div>
      <div className="col-start-2 flex items-center justify-end gap-1 sm:col-start-3">
        {action.type === 'retry' ? (
          <Button
            size="sm"
            variant="secondary"
            isPending={retry.isPending && retry.variables?.analyzer === action.analyzer}
            onPress={() =>
              retry.mutate(
                { analyzer: action.analyzer, repos: item.repos.map((ref) => ref.repo) },
                {
                  onSuccess: () => notify.success('Queued again', item.title),
                  onError: onError('Not queued'),
                },
              )
            }
          >
            {action.label}
          </Button>
        ) : (
          <HrefLink href={action.href} className={buttonClass('secondary', 'sm')}>
            {action.label}
          </HrefLink>
        )}
        {item.snoozed ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Unsnooze: ${item.title}`}
            onPress={() => unsnooze.mutate(item.id, { onError: onError('Not unsnoozed') })}
          >
            Unsnooze
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Snooze: ${item.title}`}
            onPress={() =>
              snooze.mutate(
                { id: item.id, until: snoozeUntil(new Date()) },
                { onError: onError('Not snoozed') },
              )
            }
          >
            Snooze
          </Button>
        )}
        {action.type === 'retry' ? (
          <HrefLink
            href={item.href}
            aria-label={`Open: ${item.title}`}
            className="grid size-7 place-items-center rounded-[7px] text-muted hover:bg-raise hover:text-foreground"
          >
            <ArrowUpRight aria-hidden className="size-3.5" />
          </HrefLink>
        ) : null}
      </div>
    </li>
  )
}

const groupings: readonly { id: AttentionGrouping; label: string }[] = [
  { id: 'severity', label: 'Severity' },
  { id: 'kind', label: 'Kind' },
  { id: 'repo', label: 'Repository' },
]

/** Needs action: grouped rows with a severity accent, the inline action and snooze. */
export function NeedsAction({ items, now }: { items: HomeAttentionItem[]; now: Date }) {
  const [grouping, setGrouping] = useState<AttentionGrouping>('severity')
  const [showSnoozed, setShowSnoozed] = useState(false)
  const open = items.filter((item) => !item.snoozed).length
  const snoozed = items.length - open
  return (
    <Section
      title="Needs action"
      count={open}
      actions={
        items.length ? (
          <>
            <SegmentedTabs
              aria-label="Group needs action"
              items={groupings}
              selected={grouping}
              onSelect={(id) =>
                setGrouping(groupings.find((each) => each.id === id)?.id ?? 'severity')
              }
            />
            {snoozed ? (
              <button
                type="button"
                aria-pressed={showSnoozed}
                onClick={() => setShowSnoozed(!showSnoozed)}
                className={buttonClass(showSnoozed ? 'secondary' : 'ghost', 'sm')}
              >
                Snoozed <span className="mono opacity-70">{snoozed}</span>
              </button>
            ) : null}
          </>
        ) : null
      }
    >
      {open || showSnoozed ? (
        groupAttention(items, grouping, showSnoozed).map((group) => (
          <div key={group.key} role="group" aria-label={group.label}>
            <div className="border-b border-line bg-raise/40 px-3.5 py-1.5 text-[11.5px] font-medium text-muted">
              {group.label}
              <span className="mono ms-2 text-dim">{group.items.length}</span>
            </div>
            <ul className="flex flex-col">
              {group.items.map((item) => (
                <AttentionRow key={item.id} item={item} now={now} />
              ))}
            </ul>
          </div>
        ))
      ) : (
        <EmptyState
          icon={<CircleCheck />}
          title="All clear"
          description={
            snoozed
              ? `Nothing else waits for you; ${plural(snoozed, 'item is', 'items are')} snoozed.`
              : 'Nothing waits for you right now.'
          }
        />
      )}
    </Section>
  )
}
