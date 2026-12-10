import { Dices, Pencil } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useAccount, useRenameSelf, useSetAvatar } from '../../api/queries.ts'
import { formatDate } from '../../lib/format.ts'
import {
  Avatar,
  Button,
  Dialog,
  ErrorState,
  KeyValue,
  Notice,
  Panel,
  Placeholder,
  TextField,
  notify,
} from '../../ui/index.ts'
import { useSession } from '../shell/session.ts'

function RenameDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const [value, setValue] = useState(name)
  const rename = useRenameSelf()
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title="Change your name"
      footer={
        <>
          <Button variant="tertiary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            isDisabled={!value.trim()}
            isPending={rename.isPending}
            onPress={() => rename.mutate(value.trim(), { onSuccess: onClose })}
          >
            Save
          </Button>
        </>
      }
    >
      {rename.error ? (
        <Notice tone="danger" title="Not saved">
          {messageOf(rename.error)}
        </Notice>
      ) : null}
      <TextField label="Name" value={value} onChange={setValue} isRequired autoFocus />
    </Dialog>
  )
}

/**
 * Account › Profile for the `users` provider: the name (editable), the email from GitLab, the
 * GitLab account and the avatar.
 */
function UserProfile() {
  const account = useAccount()
  const avatar = useSetAvatar()
  const { signIn } = useSession()
  const [renaming, setRenaming] = useState(false)
  if (account.isPending) return <Placeholder className="h-28" />
  if (account.isError) return <ErrorState error={account.error} />
  const user = account.data
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-4">
        <Avatar key={user.avatarUrl} src={user.avatarUrl} name={user.name} size="lg" />
        <KeyValue
          className="min-w-0 flex-1"
          rows={[
            { label: 'Name', value: user.name },
            {
              label: 'Email',
              value: user.email ?? (signIn ? 'GitLab shares no confirmed email' : 'No email'),
            },
            ...(signIn
              ? [
                  {
                    label: 'GitLab',
                    value: signIn.webUrl ? (
                      <a
                        href={signIn.webUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="mono hover:underline"
                      >
                        @{signIn.username}
                      </a>
                    ) : (
                      <span className="mono">@{signIn.username}</span>
                    ),
                  },
                ]
              : []),
            { label: 'Member since', value: formatDate(user.createdAt) },
            { label: 'User id', value: <span className="mono text-xs">{user.id}</span> },
          ]}
        />
        <div className="flex flex-col gap-2">
          <Button variant="secondary" size="sm" onPress={() => setRenaming(true)}>
            <Pencil className="size-3.5" />
            Change name
          </Button>
          <Button
            variant="secondary"
            size="sm"
            isPending={avatar.isPending}
            onPress={() =>
              avatar.mutate(crypto.randomUUID().slice(0, 12), {
                onError: (error) => notify.error('Avatar not changed', messageOf(error)),
              })
            }
          >
            <Dices className="size-3.5" />
            New avatar
          </Button>
        </div>
      </div>
      {signIn ? (
        <p className="mt-3 text-xs text-muted">
          Your email comes from GitLab and updates at each sign-in.
        </p>
      ) : null}
      {renaming ? <RenameDialog name={user.name} onClose={() => setRenaming(false)} /> : null}
    </Panel>
  )
}

/**
 * Account › Profile: who is signed in. With the `users` provider the stored profile and a new
 * random avatar; with other providers what the provider reports.
 */
export function Profile() {
  const { principal, auth } = useSession()
  if (auth.provider === 'users') return <UserProfile />
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-4">
        <Avatar src={principal.avatarUrl} name={principal.name} size="lg" />
        <KeyValue
          className="min-w-0 flex-1"
          rows={[
            { label: 'Name', value: principal.name },
            { label: 'Email', value: principal.email ?? 'No email' },
            { label: 'Signed in via', value: <span className="mono">{principal.provider}</span> },
            { label: 'User id', value: <span className="mono text-xs">{principal.id}</span> },
          ]}
        />
      </div>
      <p className="mt-3 text-xs text-muted">
        Your name and email come from how this server signs people in; change them there.
      </p>
    </Panel>
  )
}
