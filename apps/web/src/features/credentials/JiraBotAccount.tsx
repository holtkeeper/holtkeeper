import { ExternalLink, ImageUp } from 'lucide-react'
import { useRef, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useJiraCredentialAccount, useSetJiraCredentialAvatar } from '../../api/queries.ts'
import { Avatar, Button, Placeholder, notify } from '../../ui/index.ts'
import { AVATAR_ACCEPT, avatarFileProblem, versionedAvatarUrl } from './bot-account.ts'

export function JiraBotAccount({
  credentialId,
  writable,
}: {
  credentialId: string
  writable: boolean
}) {
  const accountQuery = useJiraCredentialAccount(credentialId)
  const setAvatar = useSetJiraCredentialAvatar()
  const [version, setVersion] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  if (accountQuery.isPending) return <Placeholder className="h-14" />
  if (accountQuery.isError) {
    return (
      <div className="rounded-xl border border-dashed border-separator p-3 text-xs text-muted">
        Jira account not read: {messageOf(accountQuery.error)}
      </div>
    )
  }

  const { account, canSetAvatar, manageAvatarUrl, flavor } = accountQuery.data
  const handle = account.username ? `@${account.username}` : (account.email ?? account.id)
  const src = versionedAvatarUrl(account.avatarUrl, version)

  const choose = async (file: File | undefined) => {
    if (!file) return
    const problem = await avatarFileProblem(file)
    if (problem) {
      notify.error('Not uploaded', problem)
      return
    }
    setAvatar.mutate(
      { credentialId, file },
      {
        onSuccess: () => {
          setVersion(Date.now())
          notify.success('Jira avatar updated', account.displayName)
        },
        onError: (error) => notify.error('Not uploaded', messageOf(error)),
      },
    )
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-default/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar key={src} src={src} name={account.displayName} />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{account.displayName}</div>
            <div className="truncate font-mono text-xs text-muted">{handle}</div>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {writable && canSetAvatar ? (
            <Button
              variant="ghost"
              size="sm"
              isPending={setAvatar.isPending}
              onPress={() => input.current?.click()}
            >
              <ImageUp className="size-3.5" />
              Upload avatar
            </Button>
          ) : (
            <a
              href={manageAvatarUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-muted hover:text-foreground"
            >
              Manage avatar <ExternalLink className="size-3" />
            </a>
          )}
        </div>
      </div>
      {!canSetAvatar ? (
        <span className="text-xs text-muted">
          {flavor === 'cloud'
            ? 'Jira Cloud manages user avatars in Atlassian Account settings, not via REST API tokens.'
            : 'Open your Jira profile to manage this account avatar.'}
        </span>
      ) : null}
      {writable && canSetAvatar ? (
        <input
          ref={input}
          type="file"
          accept={AVATAR_ACCEPT}
          className="hidden"
          onChange={(event) => {
            void choose(event.target.files?.[0])
            event.target.value = ''
          }}
        />
      ) : null}
    </div>
  )
}
