import type { LinkResponse, UserRole } from '@holtkeeper/api'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Bot, RefreshCw, Trash2, Users } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useAccessStatus, useSyncAccess, useUserMutations, useUsers } from '../../api/queries.ts'
import { usePeopleSummary } from '../../api/settings-people.ts'
import { formatRelative, plural } from '../../lib/format.ts'
import {
  type PeopleFilter,
  type UserStatus,
  accessLabel,
  accountLine,
  defaultPeopleFilter,
  lastSeenLabel,
  matchesPeople,
  userStatusLabels,
  userStatusOf,
  userStatusTone,
} from '../../lib/people.ts'
import { agentPresetOf, userRoleLabels, userRoleTone } from '../../lib/roles.ts'
import { parseSettingsSearch } from '../../lib/settings-sections.ts'
import { useNow } from '../../lib/use-now.ts'
import {
  Avatar,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  FilterButton,
  Notice,
  Placeholder,
  SearchInput,
  Strip,
  type StripCell,
  Table,
  Tag,
  Td,
  Th,
  Tr,
  notify,
} from '../../ui/index.ts'
import { useSectionHeader } from '../settings/section-header.ts'
import { useSession } from '../shell/session.ts'
import { AgentDialog } from './AgentDialog.tsx'
import { LinkDialog } from './LoginLinkDialog.tsx'
import { type UserSheetTab, UserSheet, isUserSheetTab } from './UserSheet.tsx'

const roleFilter = (['super-admin', 'admin', 'member', 'agent', 'legacy'] as const).map((id) => ({
  id,
  label: userRoleLabels[id],
}))
const statusFilter: { id: UserStatus; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'no-access', label: 'No access' },
  { id: 'disabled', label: 'Disabled' },
]

function PeopleStrip() {
  const { canGlobal } = useSession()
  const summary = usePeopleSummary()
  const sync = useSyncAccess()
  const now = useNow()
  if (!summary.data) return null
  const s = summary.data
  const last = s.lastSync
  const cells: StripCell[] = [
    { value: s.total, label: s.total === 1 ? 'person' : 'people' },
    { value: s.superAdmins + s.admins, label: s.superAdmins + s.admins === 1 ? 'admin' : 'admins' },
    { value: s.members, label: s.members === 1 ? 'member' : 'members' },
    { value: s.agents, label: s.agents === 1 ? 'agent' : 'agents' },
    ...(s.legacy
      ? [
          {
            value: s.legacy,
            label: s.legacy === 1 ? 'legacy account' : 'legacy accounts',
            tone: 'warning' as const,
          },
        ]
      : []),
    ...(s.noAccess
      ? [{ value: s.noAccess, label: 'without access', tone: 'warning' as const }]
      : []),
    ...(s.disabled ? [{ value: s.disabled, label: 'disabled', tone: 'none' as const }] : []),
    {
      prefix: 'Access sync',
      value: last ? formatRelative(last.at, now) : 'never',
      label: '',
      ...(last?.failed.length
        ? {
            caption: `· ${plural(last.failed.length, 'repository', 'repositories')} kept`,
            tone: 'warning' as const,
          }
        : {}),
      end: true,
    },
  ]
  return (
    <div className="flex flex-wrap items-center border-b border-line pr-3.5">
      <Strip label="People summary" cells={cells} className="min-w-0 flex-1 border-b-0" />
      {canGlobal('users:write') ? (
        <Button
          variant="ghost"
          size="sm"
          isPending={sync.isPending}
          onPress={() =>
            sync.mutate(undefined, {
              onSuccess: (status) =>
                notify.success(
                  'Access synced',
                  `${plural(status.users, 'person', 'people')} changed`,
                ),
              onError: (error) => notify.error('Access not synced', messageOf(error)),
            })
          }
        >
          <RefreshCw className="size-3.5" />
          Sync access now
        </Button>
      ) : null}
    </div>
  )
}

function ForgeWarning() {
  const status = useAccessStatus()
  if (!status.data || status.data.forgeMatched || !status.data.signIn) return null
  return (
    <div className="border-b border-line p-3.5">
      <Notice tone="warning" title="No forge serves the sign-in GitLab">
        People sign in with {status.data.signIn.url}, but no forge in Settings › Integrations points
        there. Until one does, nobody gets repository access from GitLab roles.
      </Notice>
    </div>
  )
}

/**
 * Settings › People: the strip with the last access sync, filters, a table of everyone, a fold
 * for disabled people, the agent dialog and a side sheet per person.
 */
export function People() {
  const { auth, principal, canGlobal, superAdmin } = useSession()
  const enabled = auth.provider === 'users'
  const users = useUsers(enabled)
  const now = useNow()
  const [filter, setFilter] = useState<PeopleFilter>(defaultPeopleFilter)
  const search = useSearch({ from: '/app/settings/$section' })
  const navigate = useNavigate()
  const openId = search.item ?? null
  const tab: UserSheetTab = isUserSheetTab(search.tab) ? search.tab : 'access'
  const go = (patch: { item?: string | undefined; tab?: string | undefined }) =>
    void navigate({
      to: '/settings/$section',
      params: { section: 'people' },
      search: (previous) => parseSettingsSearch({ ...previous, ...patch }),
      replace: true,
    })
  const setOpenId = (id: string | null) => go({ item: id ?? undefined, tab: undefined })
  const setTab = (next: UserSheetTab) => go({ tab: next === 'access' ? undefined : next })
  const [adding, setAdding] = useState(false)
  const [link, setLink] = useState<LinkResponse | null>(null)
  const [clearing, setClearing] = useState(false)
  const { removeLegacy } = useUserMutations()
  const list = users.data?.users ?? []
  const legacy = list.filter(
    (user) => user.role === 'legacy' && (superAdmin || agentPresetOf(user.grants) !== 'admin'),
  ).length
  useSectionHeader(
    enabled && canGlobal('users:write')
      ? {
          primary: { label: 'Add agent account', icon: Bot, onPress: () => setAdding(true) },
          more: legacy
            ? [
                {
                  label: 'Delete legacy accounts',
                  icon: Trash2,
                  danger: true,
                  onAction: () => setClearing(true),
                },
              ]
            : [],
        }
      : undefined,
  )

  if (!enabled) return null

  const shown = list.filter((user) => matchesPeople(user, filter))
  const disabled = list.filter((user) => user.disabled).length
  const showsDisabled = filter.statuses.length === 0 || filter.statuses.includes('disabled')
  const openIndex = shown.findIndex((user) => user.id === openId)
  const open = list.find((user) => user.id === openId)
  const patch = (next: Partial<PeopleFilter>) => setFilter({ ...filter, ...next })
  const step = (by: number) => {
    const next = shown[openIndex + by]
    return next ? () => setOpenId(next.id) : undefined
  }
  const previous = openIndex > 0 ? step(-1) : undefined
  const next = openIndex >= 0 ? step(1) : undefined

  return (
    <section
      id="users"
      aria-label="Users"
      className="flex flex-col overflow-hidden rounded-xl border border-line"
    >
      <PeopleStrip />
      <ForgeWarning />
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2.5">
        <SearchInput
          aria-label="Search people"
          placeholder="Name, email or GitLab username"
          value={filter.query}
          onChange={(query) => patch({ query })}
          className="w-64 max-w-full"
        />
        <FilterButton
          label="Role"
          all="All"
          options={roleFilter}
          value={filter.roles}
          onChange={(roles) =>
            patch({
              roles: roleFilter.filter((o) => roles.includes(o.id)).map((o): UserRole => o.id),
            })
          }
        />
        <FilterButton
          label="Status"
          all="All"
          options={statusFilter}
          value={filter.statuses}
          onChange={(statuses) =>
            patch({
              statuses: statusFilter.filter((o) => statuses.includes(o.id)).map((o) => o.id),
            })
          }
        />
        <span className="flex-1" />
        <span className="text-xs text-muted">
          {shown.length} of {list.length} shown
        </span>
      </div>

      {users.isPending ? (
        <Placeholder className="m-3.5 h-64" />
      ) : users.isError ? (
        <ErrorState error={users.error} />
      ) : list.length === 0 ? (
        <EmptyState icon={<Users />} title="No people" />
      ) : shown.length === 0 ? (
        <EmptyState icon={<Users />} title="Nobody matches these filters" />
      ) : (
        <Table label="People">
          <thead>
            <tr>
              <Th>Person</Th>
              <Th>Role</Th>
              <Th>Repositories</Th>
              <Th>Last seen</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map((user) => {
              const status = userStatusOf(user)
              return (
                <Tr
                  key={user.id}
                  selected={user.id === openId}
                  className={user.disabled ? 'opacity-60' : ''}
                  onClick={() => setOpenId(user.id)}
                >
                  <Td>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Avatar src={user.avatarUrl} name={user.name} size="xs" />
                      <span className="flex min-w-0 flex-col">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate font-medium">{user.name}</span>
                          {user.id === principal.id ? <Tag>you</Tag> : null}
                        </span>
                        <span className="mono truncate text-xs text-muted">
                          {accountLine(user)}
                        </span>
                      </span>
                    </span>
                  </Td>
                  <Td>
                    <Tag tone={userRoleTone[user.role]}>{userRoleLabels[user.role]}</Tag>
                  </Td>
                  <Td className="whitespace-nowrap text-muted">{accessLabel(user)}</Td>
                  <Td className="whitespace-nowrap text-muted">{lastSeenLabel(user, now)}</Td>
                  <Td className="whitespace-nowrap">
                    <Tag tone={userStatusTone[status]} dot>
                      {userStatusLabels[status]}
                    </Tag>
                  </Td>
                </Tr>
              )
            })}
          </tbody>
        </Table>
      )}

      <footer className="flex flex-wrap items-center gap-2 border-t border-line px-3.5 py-2.5 text-xs">
        {disabled && !showsDisabled ? (
          <Button
            variant="ghost"
            size="sm"
            onPress={() => patch({ statuses: [...filter.statuses, 'disabled'] })}
          >
            Disabled · {plural(disabled, 'person', 'people')}
          </Button>
        ) : null}
        <span className="flex-1" />
        <span className="text-muted">
          People sign in with GitLab; their repositories follow their GitLab roles.
        </span>
      </footer>

      {open ? (
        <UserSheet
          user={open}
          tab={tab}
          onTab={setTab}
          onClose={() => setOpenId(null)}
          {...(openIndex >= 0 ? { index: openIndex, total: shown.length } : {})}
          {...(previous ? { onPrevious: previous } : {})}
          {...(next ? { onNext: next } : {})}
        />
      ) : null}
      {adding ? <AgentDialog onClose={() => setAdding(false)} onLink={setLink} /> : null}
      {link ? <LinkDialog link={link} onClose={() => setLink(null)} /> : null}
      <ConfirmDialog
        isOpen={clearing}
        onOpenChange={setClearing}
        title={`Delete ${plural(legacy, 'legacy account', 'legacy accounts')}?`}
        confirmLabel="Delete for good"
        isPending={removeLegacy.isPending}
        onConfirm={() =>
          removeLegacy.mutate(undefined, {
            onSuccess: (result) => {
              setClearing(false)
              notify.success(
                `${plural(result.deleted.length, 'legacy account', 'legacy accounts')} deleted`,
                result.skipped.length
                  ? `${plural(result.skipped.length, 'account', 'accounts')} kept: ${result.skipped[0]?.reason ?? ''}`
                  : undefined,
              )
            },
            onError: (error) => notify.error('Not deleted', messageOf(error)),
          })
        }
      >
        Every account from before GitLab sign-in that is not an agent account goes, with its
        sessions, tokens and preferences. Agent accounts and people who sign in with GitLab stay.
        The audit log keeps what they did. This cannot be undone.
      </ConfirmDialog>
    </section>
  )
}
