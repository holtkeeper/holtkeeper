import type { RepoRef, ReviewDefaultItemView } from '@holtkeeper/api'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useReviewDefaults, useReviewRuleMutations } from '../../api/queries.ts'
import { formatDate } from '../../lib/format.ts'
import {
  Button,
  ErrorState,
  Placeholder,
  SideSheet,
  Switch,
  TextField,
  notify,
} from '../../ui/index.ts'

const offText = (item: ReviewDefaultItemView) =>
  item.off
    ? `Off since ${formatDate(item.off.at)} by ${item.off.byName ?? item.off.by}${item.off.reason ? `: ${item.off.reason}` : ''}`
    : undefined

/**
 * The Holtkeeper defaults panel: the switchable items of the default review practice by group,
 * who turned an item off, when and why, Turn all on, and the always-on core. Turning an item off
 * asks for an optional reason first. Read-only without `canManage`.
 */
export function DefaultsPanel({ repo, onClose }: { repo: RepoRef; onClose: () => void }) {
  const defaults = useReviewDefaults(repo)
  const { setDefault } = useReviewRuleMutations(repo)
  const [asking, setAsking] = useState<string | undefined>(undefined)
  const [reason, setReason] = useState('')
  const data = defaults.data
  const set = (input: { id: string; on: boolean; reason?: string } | { allOn: true }) =>
    setDefault.mutate(input, {
      onSuccess: () => {
        setAsking(undefined)
        setReason('')
      },
      onError: (error) => notify.error('Not saved', messageOf(error)),
    })
  return (
    <SideSheet
      open
      onClose={onClose}
      title="Holtkeeper defaults"
      {...(data
        ? {
            progress: {
              segments: [{ value: data.on, tone: 'info' as const, label: 'On' }],
              total: data.total,
              label: `${data.on} of ${data.total} on`,
            },
          }
        : {})}
      {...(data?.canManage && data.on < data.total
        ? {
            actions: (
              <Button
                size="sm"
                variant="secondary"
                isPending={setDefault.isPending}
                onPress={() => set({ allOn: true })}
              >
                Turn all on
              </Button>
            ),
          }
        : {})}
    >
      {defaults.isError ? <ErrorState error={defaults.error} /> : null}
      {!data && !defaults.isError ? <Placeholder className="h-64" /> : null}
      {data ? (
        <div className="flex flex-col gap-5">
          {data.source === 'inherited' && data.pattern ? (
            <p className="text-xs text-muted">Inherited from {data.pattern}.</p>
          ) : null}
          {data.groups.map((group) => (
            <section key={group.id} aria-label={group.label} className="flex flex-col gap-2.5">
              <h3 className="text-[10.5px] font-semibold tracking-wider text-dim uppercase">
                {group.label}
              </h3>
              {group.items.map((item) => {
                const description = [item.detail, offText(item)].filter(Boolean).join(' · ')
                return (
                  <div key={item.id} className="flex flex-col gap-2">
                    <Switch
                      label={item.label}
                      {...(description ? { description } : {})}
                      isSelected={item.on && asking !== item.id}
                      isDisabled={!data.canManage || setDefault.isPending}
                      onChange={(on) => {
                        if (on) {
                          if (asking === item.id) setAsking(undefined)
                          else set({ id: item.id, on: true })
                          return
                        }
                        setReason('')
                        setAsking(item.id)
                      }}
                    />
                    {asking === item.id ? (
                      <div className="flex flex-wrap items-end gap-2 pl-10">
                        <TextField
                          label="Why turn it off (optional)"
                          value={reason}
                          onChange={setReason}
                          placeholder="No test suite yet"
                          autoFocus
                          className="min-w-56 flex-1"
                        />
                        <Button
                          size="sm"
                          variant="primary"
                          isPending={setDefault.isPending}
                          onPress={() =>
                            set({
                              id: item.id,
                              on: false,
                              ...(reason.trim() && { reason: reason.trim() }),
                            })
                          }
                        >
                          Turn off
                        </Button>
                        <Button size="sm" variant="ghost" onPress={() => setAsking(undefined)}>
                          Cancel
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </section>
          ))}
          <p className="rounded-lg border border-line bg-raise px-3 py-2 text-xs text-muted">
            {data.core} Move the block in the page to change what wins over it.
          </p>
        </div>
      ) : null}
    </SideSheet>
  )
}
