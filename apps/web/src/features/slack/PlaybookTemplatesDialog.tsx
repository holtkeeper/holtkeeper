import type { SlackOpsPlaybookTemplate } from '@holtkeeper/api'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useCreateSlackOpsTemplate,
  useDeleteSlackOpsTemplate,
  useSlackOpsTemplates,
  useUpdateSlackOpsTemplate,
} from '../../api/queries.ts'
import { Button, Dialog, Tag, TextField, notify } from '../../ui/index.ts'

export function PlaybookTemplatesDialog({
  open,
  onOpenChange,
  canWrite,
  onApply,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  canWrite: boolean
  onApply?: (playbook: string) => void
}) {
  const templatesQuery = useSlackOpsTemplates()
  const createTemplate = useCreateSlackOpsTemplate()
  const updateTemplate = useUpdateSlackOpsTemplate()
  const deleteTemplate = useDeleteSlackOpsTemplate()

  const [editing, setEditing] = useState<SlackOpsPlaybookTemplate | 'new' | undefined>()
  const [name, setName] = useState('')
  const [playbook, setPlaybook] = useState('')

  const templates = templatesQuery.data?.templates ?? []

  const startNew = () => {
    setEditing('new')
    setName('')
    setPlaybook('')
  }

  const startEdit = (tpl: SlackOpsPlaybookTemplate) => {
    setEditing(tpl)
    setName(tpl.name)
    setPlaybook(tpl.playbook)
  }

  const cancelEdit = () => {
    setEditing(undefined)
    setName('')
    setPlaybook('')
  }

  const save = () => {
    const cleanName = name.trim()
    const cleanPlaybook = playbook.trim()
    if (!cleanName || !cleanPlaybook) return
    if (editing === 'new') {
      createTemplate.mutate(
        { name: cleanName, playbook: cleanPlaybook },
        {
          onSuccess: () => {
            notify.success(`Created template "${cleanName}"`)
            cancelEdit()
          },
          onError: (err) => notify.error('Could not create template', messageOf(err)),
        },
      )
      return
    }
    if (editing) {
      updateTemplate.mutate(
        { id: editing.id, input: { name: cleanName, playbook: cleanPlaybook } },
        {
          onSuccess: () => {
            notify.success(`Updated template "${cleanName}"`)
            cancelEdit()
          },
          onError: (err) => notify.error('Could not update template', messageOf(err)),
        },
      )
    }
  }

  const remove = (tpl: SlackOpsPlaybookTemplate) => {
    deleteTemplate.mutate(tpl.id, {
      onSuccess: () => {
        notify.success(`Deleted template "${tpl.name}"`)
        if (editing && editing !== 'new' && editing.id === tpl.id) cancelEdit()
      },
      onError: (err) => notify.error('Could not delete template', messageOf(err)),
    })
  }

  return (
    <Dialog
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) cancelEdit()
        onOpenChange(next)
      }}
      title="Playbook templates"
      description="Create and maintain reusable channel playbooks that admins can apply to any Slack channel."
      size="lg"
      footer={
        editing ? (
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" onPress={cancelEdit}>
              Cancel
            </Button>
            <Button
              variant="primary"
              isDisabled={!name.trim() || !playbook.trim()}
              isPending={createTemplate.isPending || updateTemplate.isPending}
              onPress={save}
            >
              {editing === 'new' ? 'Create template' : 'Save template'}
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            {canWrite ? (
              <Button variant="secondary" onPress={startNew}>
                <Plus className="size-3.5" />
                New template
              </Button>
            ) : (
              <span />
            )}
            <Button variant="primary" onPress={() => onOpenChange(false)}>
              Done
            </Button>
          </div>
        )
      }
    >
      {editing ? (
        <div className="flex flex-col gap-3">
          <TextField
            label="Template title"
            placeholder="Release & deploy (production)"
            value={name}
            onChange={setName}
            isRequired
          />
          <TextField
            label="Playbook instructions"
            placeholder="Describe how the bot should handle release, tagging, and deployment requests..."
            multiline
            rows={12}
            value={playbook}
            onChange={setPlaybook}
            isRequired
          />
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="flex flex-col gap-1.5 rounded-xl border border-line bg-raise p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">{tpl.name}</span>
                  {tpl.builtIn ? <Tag>built-in</Tag> : <Tag tone="info">custom</Tag>}
                </div>
                <div className="flex items-center gap-1">
                  {onApply ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => {
                        onApply(tpl.playbook)
                        onOpenChange(false)
                      }}
                    >
                      Apply
                    </Button>
                  ) : null}
                  {canWrite && !tpl.builtIn ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        isIconOnly
                        aria-label={`Edit ${tpl.name}`}
                        onPress={() => startEdit(tpl)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        isIconOnly
                        aria-label={`Delete ${tpl.name}`}
                        isPending={deleteTemplate.isPending}
                        onPress={() => remove(tpl)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>
              <p className="line-clamp-3 text-xs text-muted whitespace-pre-wrap">{tpl.playbook}</p>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  )
}
