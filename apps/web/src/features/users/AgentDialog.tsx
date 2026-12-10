import type { LinkResponse } from '@holtkeeper/api'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useUserMutations } from '../../api/queries.ts'
import { Button, Dialog, Notice, TextField } from '../../ui/index.ts'
import { useSession } from '../shell/session.ts'
import { RolePicker } from './RolePicker.tsx'

/** Creates an agent account with a preset, then hands over its first login link. */
export function AgentDialog({
  onClose,
  onLink,
}: {
  onClose: () => void
  onLink: (link: LinkResponse) => void
}) {
  const { superAdmin } = useSession()
  const [name, setName] = useState('')
  const [preset, setPreset] = useState<'viewer' | 'admin'>('viewer')
  const { createAgent } = useUserMutations()
  const save = () =>
    createAgent.mutate(
      { name: name.trim(), preset },
      {
        onSuccess: (link) => {
          onClose()
          onLink(link)
        },
      },
    )
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title="Add agent account"
      description="For AI agents and scripts that use the web UI. People sign in with GitLab instead."
      footer={
        <>
          <Button variant="tertiary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onPress={save}
            isDisabled={!name.trim()}
            isPending={createAgent.isPending}
          >
            Create and issue login link
          </Button>
        </>
      }
    >
      {createAgent.error ? (
        <Notice tone="danger" title="Not created">
          {messageOf(createAgent.error)}
        </Notice>
      ) : null}
      <TextField label="Name" value={name} onChange={setName} isRequired autoFocus />
      <RolePicker
        label="Preset"
        value={preset}
        onChange={setPreset}
        {...(superAdmin ? {} : { adminLocked: true })}
      />
    </Dialog>
  )
}
