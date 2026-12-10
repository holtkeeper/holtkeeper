import type { LinkResponse, LoginLinkInput, UserView } from '@holtkeeper/api'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useUserMutations } from '../../api/queries.ts'
import { Button, Dialog, Notice, Segmented } from '../../ui/index.ts'
import { LinkBody } from './LinkBody.tsx'

type Ttl = NonNullable<LoginLinkInput['ttl']>

const ttls: { id: Ttl; label: string }[] = [
  { id: '15m', label: '15 minutes' },
  { id: '1h', label: '1 hour' },
  { id: '24h', label: '24 hours' },
]

/** Shows a login link once, ready to copy. */
export function LinkDialog({ link, onClose }: { link: LinkResponse; onClose: () => void }) {
  const url = new URL(link.link, window.location.origin).toString()
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title={`Login link for ${link.user.name}`}
      description="Shown only once and works once. Hand it to the agent over a trusted channel."
      footer={
        <Button variant="primary" onPress={onClose}>
          Done
        </Button>
      }
    >
      <LinkBody url={url} expiresAt={link.expiresAt} />
    </Dialog>
  )
}

/** Picks how long a new login link of an agent account lives, then shows it once. */
export function LoginLinkDialog({ user, onClose }: { user: UserView; onClose: () => void }) {
  const [ttl, setTtl] = useState<Ttl>('15m')
  const { loginLink } = useUserMutations()
  if (loginLink.data) return <LinkDialog link={loginLink.data} onClose={onClose} />
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title={`Issue login link for ${user.name}`}
      description="Opening the link signs the agent in once; it does not end other sessions."
      footer={
        <>
          <Button variant="tertiary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            isPending={loginLink.isPending}
            onPress={() => loginLink.mutate({ id: user.id, input: { ttl } })}
          >
            Issue link
          </Button>
        </>
      }
    >
      {loginLink.error ? (
        <Notice tone="danger" title="No link issued">
          {messageOf(loginLink.error)}
        </Notice>
      ) : null}
      <Segmented aria-label="Link expires after" options={ttls} value={ttl} onChange={setTtl} />
    </Dialog>
  )
}
