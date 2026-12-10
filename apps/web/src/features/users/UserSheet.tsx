import type { UserView } from '@holtkeeper/api'
import { KeyRound, Pencil, Power, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useHistory, useUserAccess, useUserMutations } from '../../api/queries.ts'
import { actionLabel, outcomeLabel, outcomeTone, targetLabel } from '../../lib/audit-log.ts'
import { formatDate, formatDateTime, formatRelative, shortId } from '../../lib/format.ts'
import {
  accessLabel,
  accountLine,
  lastSeenLabel,
  userStatusLabels,
  userStatusOf,
  userStatusTone,
} from '../../lib/people.ts'
import {
  agentPresetOf,
  forgeLevelLabel,
  repoRoleLabel,
  userRoleLabels,
  userRoleTone,
} from '../../lib/roles.ts'
import { useNow } from '../../lib/use-now.ts'
import {
  Avatar,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  ErrorState,
  KeyValue,
  LoadMore,
  Notice,
  notify,
  Placeholder,
  quietActionsOf,
  SideSheet,
  Table,
  Tag,
  Td,
  TextField,
  Th,
  Tooltip,
} from '../../ui/index.ts'
import { useSession } from '../shell/session.ts'
import { LoginLinkDialog } from './LoginLinkDialog.tsx'
import { RolePicker } from './RolePicker.tsx'

const sheetTabs = ['access', 'role', 'activity'] as const

export type UserSheetTab = (typeof sheetTabs)[number]

/** Whether `value` names a tab of the user sheet. */
export const isUserSheetTab = (value: unknown): value is UserSheetTab =>
  sheetTabs.some((tab) => tab === value)

function AccessTab({ user }: { user: UserView }) {
  const access = useUserAccess(user.id, user.role !== 'agent' && user.role !== 'legacy')
  const now = useNow()
  if (user.role === 'legacy')
    return (
      <p className="text-[12.5px] text-muted">
        Legacy accounts come from before GitLab sign-in and cannot sign in any more. If the person
        signs in with GitLab under the same email, this account becomes theirs again; otherwise
        delete it.
      </p>
    )
  if (user.role === 'agent')
    return (
      <p className="text-[12.5px] text-muted">
        Agent accounts have no GitLab account: their preset decides what they reach. See Role.
      </p>
    )
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted">
        Access comes from GitLab roles; change it in GitLab. Holtkeeper reads it at each sign-in and
        every six hours.
      </p>
      {user.role === 'super-admin' || user.role === 'admin' ? (
        <p className="text-[12.5px] text-muted">
          As {userRoleLabels[user.role].toLowerCase()} they reach every repository whatever their
          GitLab roles.
        </p>
      ) : null}
      {access.isPending ? (
        <Placeholder className="h-32" />
      ) : access.isError ? (
        <ErrorState error={access.error} />
      ) : access.data.repos.length === 0 ? (
        <EmptyState
          title="No repositories"
          description="GitLab gives them no tracked repository."
        />
      ) : (
        <Table label={`Repositories of ${user.name}`}>
          <thead>
            <tr>
              <Th>Repository</Th>
              <Th>GitLab role</Th>
              <Th>Holtkeeper</Th>
              <Th>Synced</Th>
            </tr>
          </thead>
          <tbody>
            {access.data.repos.map((repo) => (
              <tr key={`${repo.forge}:${repo.path}`}>
                <Td className="mono text-xs">{repo.path}</Td>
                <Td className="whitespace-nowrap">
                  {forgeLevelLabel(repo.level)}
                  {repo.source === 'sign-in' ? '+' : ''}
                </Td>
                <Td>
                  <Tag tone={repo.role === 'manage' ? 'accent' : 'default'}>
                    {repoRoleLabel(repo.role)}
                  </Tag>
                </Td>
                <Td className="whitespace-nowrap text-xs text-muted">
                  <time dateTime={repo.syncedAt} title={formatDateTime(repo.syncedAt)}>
                    {repo.source === 'sign-in' ? 'Sign-in' : 'Sync'} ·{' '}
                    {formatRelative(repo.syncedAt, now)}
                  </time>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  )
}

function RoleTab({ user, self }: { user: UserView; self: boolean }) {
  const { canGlobal, superAdmin } = useSession()
  const { update } = useUserMutations()
  const save = (input: { admin?: boolean; preset?: 'viewer' | 'admin' }, done: string) =>
    update.mutate(
      { id: user.id, input },
      {
        onSuccess: () => notify.success(done, user.name),
        onError: (error) => notify.error('Not saved', messageOf(error)),
      },
    )
  if (user.role === 'super-admin')
    return (
      <Notice tone="accent" title="Super admin · from config">
        The server config names their GitLab username. Only a config change removes them.
      </Notice>
    )
  if (user.role === 'legacy')
    return (
      <Notice tone="warning" title="Legacy account">
        It has no role to change: it cannot sign in. Rename, disable or delete it.
      </Notice>
    )
  if (user.role === 'agent') {
    const preset = agentPresetOf(user.grants)
    const locked = self || !canGlobal('users:write') || (preset === 'admin' && !superAdmin)
    return (
      <div className="flex flex-col gap-2">
        <RolePicker
          label={`Preset of ${user.name}`}
          value={preset}
          current={preset}
          isDisabled={locked || update.isPending}
          {...(superAdmin ? {} : { adminLocked: true })}
          onChange={(next) => save({ preset: next }, 'Preset saved')}
        />
        <p className="text-xs text-muted">Changing the preset signs the agent out everywhere.</p>
      </div>
    )
  }
  const admin = user.role === 'admin'
  return (
    <div className="flex flex-col gap-3">
      <KeyValue
        rows={[
          { label: 'Role', value: userRoleLabels[user.role] },
          { label: 'Repositories', value: accessLabel(user) },
        ]}
      />
      {superAdmin && !self ? (
        <Button
          variant="secondary"
          size="sm"
          isPending={update.isPending}
          onPress={() => save({ admin: !admin }, admin ? 'Admin removed' : 'Made admin')}
        >
          {admin ? <ShieldOff className="size-3.5" /> : <ShieldCheck className="size-3.5" />}
          {admin ? 'Remove admin' : 'Make admin'}
        </Button>
      ) : (
        <p className="text-xs text-muted">Only super admins make or remove admins.</p>
      )}
    </div>
  )
}

function ActivityTab({ user }: { user: UserView }) {
  const history = useHistory({ actor: user.id }, true, 25)
  const now = useNow()
  const events = history.data?.pages.flatMap((page) => page.events) ?? []
  return (
    <div className="flex flex-col gap-3">
      <KeyValue
        rows={[
          { label: 'Last seen', value: lastSeenLabel(user, now) },
          { label: 'Added', value: formatDate(user.createdAt) },
        ]}
      />
      {history.isPending ? (
        <Placeholder className="h-40" />
      ) : history.isError ? (
        <ErrorState error={history.error} />
      ) : events.length === 0 ? (
        <p className="text-[12.5px] text-muted">Nothing you can see in the audit log yet.</p>
      ) : (
        <ul aria-label={`Activity of ${user.name}`} className="flex flex-col">
          {events.map((event) => (
            <li
              key={event.id}
              className="flex items-baseline gap-2 border-b border-line py-1.5 text-[12.5px] last:border-b-0"
            >
              <Tooltip content={formatDateTime(event.at)}>
                <time tabIndex={0} dateTime={event.at} className="w-24 shrink-0 text-xs text-muted">
                  {formatRelative(event.at, now)}
                </time>
              </Tooltip>
              <span className="min-w-0 flex-1">
                <span>{actionLabel(event.action)}</span>
                <span className="mono ml-1.5 text-xs text-muted">{targetLabel(event.target)}</span>
              </span>
              {event.outcome !== 'ok' ? (
                <Tag tone={outcomeTone(event.outcome)}>{outcomeLabel(event.outcome)}</Tag>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {history.hasNextPage ? (
        <LoadMore
          onLoad={() => void history.fetchNextPage()}
          isPending={history.isFetchingNextPage}
        >
          Older
        </LoadMore>
      ) : null}
    </div>
  )
}

function EditNameDialog({ user, onClose }: { user: UserView; onClose: () => void }) {
  const [name, setName] = useState(user.name)
  const { update } = useUserMutations()
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title={`Rename ${user.name}`}
      footer={
        <>
          <Button variant="tertiary" onPress={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            isDisabled={!name.trim()}
            isPending={update.isPending}
            onPress={() =>
              update.mutate({ id: user.id, input: { name: name.trim() } }, { onSuccess: onClose })
            }
          >
            Save
          </Button>
        </>
      }
    >
      {update.error ? (
        <Notice tone="danger" title="Not saved">
          {messageOf(update.error)}
        </Notice>
      ) : null}
      <TextField label="Name" value={name} onChange={setName} isRequired autoFocus />
    </Dialog>
  )
}

/**
 * One person as a side sheet over the People table: role and status, quiet actions (an
 * agent's login link, disable), and Access, Role and Activity tabs.
 */
export function UserSheet({
  user,
  tab,
  onTab,
  onClose,
  ...position
}: {
  user: UserView
  tab: UserSheetTab
  onTab: (tab: UserSheetTab) => void
  onClose: () => void
  index?: number
  total?: number
  onPrevious?: () => void
  onNext?: () => void
}) {
  const { canGlobal, principal, superAdmin } = useSession()
  const { update, remove } = useUserMutations()
  const [editing, setEditing] = useState(false)
  const [disabling, setDisabling] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [issuing, setIssuing] = useState(false)
  const self = user.id === principal.id
  const canWrite = canGlobal('users:write') && !self && user.role !== 'super-admin'
  const protectedAdmin =
    (user.role === 'admin' ||
      ((user.role === 'agent' || user.role === 'legacy') &&
        agentPresetOf(user.grants) === 'admin')) &&
    !superAdmin
  const status = userStatusOf(user)

  const linkAction =
    user.role === 'agent' && canWrite && !user.disabled && !protectedAdmin
      ? { label: 'Issue login link', icon: KeyRound, onPress: () => setIssuing(true) }
      : undefined
  const toggle =
    canWrite && !protectedAdmin
      ? {
          label: user.disabled ? 'Enable' : 'Disable',
          icon: Power,
          onPress: () =>
            user.disabled
              ? update.mutate(
                  { id: user.id, input: { disabled: false } },
                  { onError: (error) => notify.error('Not saved', messageOf(error)) },
                )
              : setDisabling(true),
        }
      : undefined

  return (
    <SideSheet
      open
      onClose={onClose}
      id={shortId(user.id)}
      copyId={user.id}
      title={user.name}
      {...position}
      quietActions={quietActionsOf([linkAction, toggle].filter((a) => a !== undefined))}
      more={
        canWrite && !protectedAdmin
          ? [
              { label: 'Rename', icon: Pencil, onAction: () => setEditing(true) },
              { label: 'Delete', icon: Trash2, danger: true, onAction: () => setDeleting(true) },
            ]
          : []
      }
      tabs={{
        'aria-label': 'Person details',
        selected: tab,
        onSelect: (id) => {
          const next = sheetTabs.find((t) => t === id)
          if (next) onTab(next)
        },
        items: [
          { id: 'access', label: 'Access', badge: user.access.manage + user.access.read },
          { id: 'role', label: 'Role' },
          { id: 'activity', label: 'Activity' },
        ],
      }}
    >
      <div className="mb-4 flex flex-col gap-2.5">
        <div className="flex items-center gap-2.5">
          <Avatar src={user.avatarUrl} name={user.name} />
          <div className="flex min-w-0 flex-col">
            <span className="truncate font-semibold">
              {user.name}
              {self ? <span className="ml-1.5 text-xs font-normal text-muted">you</span> : null}
            </span>
            {user.gitlab ? (
              user.gitlab.webUrl ? (
                <a
                  href={user.gitlab.webUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mono truncate text-xs text-muted hover:text-foreground"
                >
                  GitLab @{user.gitlab.username}
                </a>
              ) : (
                <span className="mono truncate text-xs text-muted">
                  GitLab @{user.gitlab.username}
                </span>
              )
            ) : (
              <span className="text-xs text-muted">{accountLine(user)}</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Tag tone={userStatusTone[status]} dot>
            {userStatusLabels[status]}
          </Tag>
          <Tag tone={userRoleTone[user.role]}>{userRoleLabels[user.role]}</Tag>
          <span className="text-xs text-muted">
            Added {formatDate(user.createdAt)}
            {user.creator ? ` by ${user.creator.name}` : ''}
          </span>
        </div>
        {user.email ? <p className="mono text-xs text-muted">{user.email}</p> : null}
      </div>
      {tab === 'access' ? (
        <AccessTab user={user} />
      ) : tab === 'role' ? (
        <RoleTab key={user.id} user={user} self={self} />
      ) : (
        <ActivityTab user={user} />
      )}
      {editing ? <EditNameDialog user={user} onClose={() => setEditing(false)} /> : null}
      {issuing ? <LoginLinkDialog user={user} onClose={() => setIssuing(false)} /> : null}
      <ConfirmDialog
        isOpen={disabling}
        onOpenChange={setDisabling}
        title={`Disable ${user.name}?`}
        confirmLabel="Disable"
        isPending={update.isPending}
        onConfirm={() =>
          update.mutate(
            { id: user.id, input: { disabled: true } },
            {
              onSuccess: () => setDisabling(false),
              onError: (error) => notify.error('Not saved', messageOf(error)),
            },
          )
        }
      >
        {user.name} is signed out everywhere and cannot sign in until someone enables them again.
      </ConfirmDialog>
      <ConfirmDialog
        isOpen={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${user.name}?`}
        confirmLabel="Delete for good"
        isPending={remove.isPending}
        onConfirm={() =>
          remove.mutate(user.id, {
            onSuccess: () => {
              setDeleting(false)
              notify.success('Account deleted', user.name)
              onClose()
            },
            onError: (error) => notify.error('Not deleted', messageOf(error)),
          })
        }
      >
        The account of {user.name} ({accountLine(user)}) goes with its sessions, tokens and
        preferences. The audit log keeps what it did. This cannot be undone.
        {user.role === 'member' || user.role === 'admin'
          ? ' If they still have GitLab access, signing in again creates a new account.'
          : null}
      </ConfirmDialog>
    </SideSheet>
  )
}
