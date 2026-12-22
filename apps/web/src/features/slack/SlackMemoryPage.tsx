import type { SlackOpsMemoryKind } from '@holtkeeper/api'
import { Brain, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useAddSlackOpsMemory,
  useDeleteSlackOpsMemory,
  useMe,
  useSlackOpsMemories,
} from '../../api/queries.ts'
import { canGlobal } from '../../lib/access.ts'
import { formatDateTime, formatRelative } from '../../lib/format.ts'
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  ListFooter,
  Page,
  Placeholder,
  Segmented,
  Table,
  Tag,
  Td,
  TextField,
  Th,
  Tr,
  notify,
} from '../../ui/index.ts'

type KindFilter = 'all' | SlackOpsMemoryKind

function AddMemoryDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const addMemory = useAddSlackOpsMemory()
  const [kind, setKind] = useState<SlackOpsMemoryKind>('alias')
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const [channelId, setChannelId] = useState('')
  const [repo, setRepo] = useState('')

  const save = () => {
    if (!key.trim() || !value.trim()) return
    addMemory.mutate(
      {
        kind,
        key: key.trim(),
        value: value.trim(),
        ...(channelId.trim() ? { channelId: channelId.trim() } : {}),
        ...(repo.trim() ? { repo: repo.trim() } : {}),
      },
      {
        onSuccess: () => {
          notify.success('Memory added')
          setKey('')
          setValue('')
          setChannelId('')
          setRepo('')
          onOpenChange(false)
        },
        onError: (err) => notify.error('Could not add memory', messageOf(err)),
      },
    )
  }

  return (
    <Dialog
      isOpen={open}
      onOpenChange={onOpenChange}
      title="Add Slack agent memory"
      description="Teach the bot project aliases, release conventions or channel notes used during future requests."
      footer={
        <>
          <Button variant="tertiary" onPress={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            isDisabled={!key.trim() || !value.trim()}
            isPending={addMemory.isPending}
            onPress={save}
          >
            Save memory
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium">Kind</span>
          <Segmented
            aria-label="Memory kind"
            options={[
              { id: 'alias', label: 'Alias' },
              { id: 'convention', label: 'Convention' },
              { id: 'note', label: 'Note' },
            ]}
            value={kind}
            onChange={setKind}
          />
        </div>
        <TextField
          label="Key"
          placeholder={kind === 'alias' ? 'storefront' : 'release-branch-rule'}
          value={key}
          onChange={setKey}
        />
        <TextField
          label="Value"
          placeholder={
            kind === 'alias'
              ? 'work:acme/storefront-web'
              : 'Always create release MRs with squash=false'
          }
          multiline
          rows={3}
          value={value}
          onChange={setValue}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <TextField
            label="Channel ID (optional)"
            placeholder="Global across channels"
            mono
            value={channelId}
            onChange={setChannelId}
          />
          <TextField
            label="Repository (optional)"
            placeholder="work:acme/storefront-web"
            mono
            value={repo}
            onChange={setRepo}
          />
        </div>
      </div>
    </Dialog>
  )
}

export function SlackMemoryPage() {
  const me = useMe()
  const memoriesQuery = useSlackOpsMemories()
  const deleteMemory = useDeleteSlackOpsMemory()
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [query, setQuery] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)

  const canWrite = canGlobal(me.data?.principal, 'settings:write')
  const memories = memoriesQuery.data?.memories ?? []
  const filtered = memories.filter((item) => {
    if (kindFilter !== 'all' && item.kind !== kindFilter) return false
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
      item.key.toLowerCase().includes(q) ||
      item.value.toLowerCase().includes(q) ||
      (item.repo?.toLowerCase().includes(q) ?? false) ||
      (item.channelId?.toLowerCase().includes(q) ?? false)
    )
  })

  return (
    <Page
      crumbs={[{ label: 'Slack', link: { to: '/slack' } }, { label: 'Memory' }]}
      search={{
        value: query,
        onChange: setQuery,
        'aria-label': 'Filter Slack memories',
        placeholder: 'Find by alias, value, repository or channel',
      }}
      filters={
        <Segmented
          aria-label="Memory kind filter"
          size="sm"
          options={[
            { id: 'all', label: 'All' },
            { id: 'alias', label: 'Aliases' },
            { id: 'convention', label: 'Conventions' },
            { id: 'note', label: 'Notes' },
          ]}
          value={kindFilter}
          onChange={setKindFilter}
        />
      }
      actions={
        canWrite ? (
          <Button size="sm" variant="primary" onPress={() => setDialogOpen(true)}>
            <Plus className="size-3.5" />
            Add memory
          </Button>
        ) : undefined
      }
    >
      {memoriesQuery.isPending ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2].map((i) => (
            <Placeholder key={i} className="h-10" />
          ))}
        </div>
      ) : memoriesQuery.isError ? (
        <ErrorState error={memoriesQuery.error} />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-panel">
          {filtered.length === 0 ? (
            <EmptyState
              icon={<Brain />}
              title={
                query || kindFilter !== 'all' ? 'No matching memories' : 'No saved memories yet'
              }
              description="Aliases learned from Slack threads and manually added conventions appear here."
            />
          ) : (
            <Table label="Slack agent memories">
              <thead>
                <tr>
                  <Th>Kind</Th>
                  <Th>Key</Th>
                  <Th>Value</Th>
                  <Th>Scope</Th>
                  <Th>Source</Th>
                  <Th>Updated</Th>
                  <Th align="right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <Tr key={item.id}>
                    <Td>
                      <Tag tone={item.kind === 'alias' ? 'info' : 'default'}>{item.kind}</Tag>
                    </Td>
                    <Td className="mono text-xs font-semibold">{item.key}</Td>
                    <Td className="max-w-96 text-xs text-muted">{item.value}</Td>
                    <Td>
                      <div className="flex flex-wrap gap-1">
                        {item.channelId ? <Tag mono>{item.channelId}</Tag> : <Tag>global</Tag>}
                        {item.repo ? <Tag mono>{item.repo}</Tag> : null}
                      </div>
                    </Td>
                    <Td>
                      <Tag tone={item.source === 'learned' ? 'accent' : 'default'}>
                        {item.source}
                      </Tag>
                    </Td>
                    <Td className="whitespace-nowrap text-xs text-muted">
                      <span title={formatDateTime(item.updatedAt)}>
                        {formatRelative(item.updatedAt)}
                      </span>
                    </Td>
                    <Td align="right">
                      {canWrite ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          isIconOnly
                          aria-label={`Delete ${item.key}`}
                          isPending={deleteMemory.isPending}
                          onPress={() =>
                            deleteMemory.mutate(item.id, {
                              onSuccess: () => notify.success(`Deleted "${item.key}"`),
                              onError: (err) => notify.error('Delete failed', messageOf(err)),
                            })
                          }
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      ) : null}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
          {memories.length > 0 ? (
            <ListFooter
              className="border-t border-line"
              shown={filtered.length}
              total={memories.length}
              noun="memories"
            />
          ) : null}
        </div>
      )}

      <AddMemoryDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </Page>
  )
}
