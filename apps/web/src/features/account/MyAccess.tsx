import { RefreshCw } from 'lucide-react'

import { useAccount, useDescribeScope } from '../../api/queries.ts'
import { actionLabels, roleLabel, summarizeGrants } from '../../lib/access.ts'
import { formatDateTime, formatRelative } from '../../lib/format.ts'
import { callerRoleOf, forgeLevelLabel, repoRoleLabel } from '../../lib/roles.ts'
import { signInUrl } from '../../lib/signin-errors.ts'
import { useNow } from '../../lib/use-now.ts'
import {
  EmptyState,
  ErrorState,
  Notice,
  Panel,
  Placeholder,
  Table,
  Tag,
  Td,
  Th,
  buttonClass,
} from '../../ui/index.ts'
import { useSession } from '../shell/session.ts'

function RepoAccess() {
  const account = useAccount()
  const { auth } = useSession()
  const now = useNow()
  const login = auth.methods[0]
  if (account.isPending) return <Placeholder className="h-40" />
  if (account.isError) return <ErrorState error={account.error} />
  const { repos } = account.data
  return (
    <Panel
      title="Repositories"
      description="From your GitLab roles: the manage role and up manages a repository here, lower roles read it. Holtkeeper reads them at each sign-in and every six hours."
      actions={
        login ? (
          <a
            href={signInUrl(login.url, '/account/access', { sync: true })}
            className={buttonClass('secondary', 'sm')}
          >
            <RefreshCw className="size-3.5" />
            Refresh from GitLab
          </a>
        ) : null
      }
    >
      {repos.length ? (
        <Table label="Your repositories">
          <thead>
            <tr>
              <Th>Repository</Th>
              <Th>GitLab role</Th>
              <Th>Holtkeeper</Th>
              <Th>Synced</Th>
            </tr>
          </thead>
          <tbody>
            {repos.map((repo) => (
              <tr key={`${repo.forge}:${repo.path}`}>
                <Td className="mono text-xs">{repo.path}</Td>
                <Td className="whitespace-nowrap">
                  {forgeLevelLabel(repo.level)}
                  {repo.source === 'sign-in' ? ' or higher' : ''}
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
      ) : (
        <EmptyState
          title="No repositories from GitLab"
          description="GitLab gives you no role in a repository Holtkeeper tracks."
        />
      )}
    </Panel>
  )
}

/**
 * Account › My access: the caller's role; for people signed in with GitLab the repositories their
 * GitLab roles give them, with a refresh that signs in again; for everyone else each grant.
 */
export function MyAccess() {
  const session = useSession()
  const role = callerRoleOf(session)
  return (
    <div className="flex flex-col gap-4">
      {role === 'super-admin' ? (
        <Notice tone="accent" title="Super admin · from config">
          The server config names your GitLab username: you reach everything everywhere.
        </Notice>
      ) : role === 'admin' ? (
        <Notice tone="accent" title="Admin">
          You reach every repository, whatever your GitLab roles.
        </Notice>
      ) : null}
      {session.signIn ? <RepoAccess /> : null}
      {role === 'member' ? null : <Grants />}
    </div>
  )
}

/** Each grant with where it applies and what it allows. */
function Grants() {
  const describeScope = useDescribeScope()
  const { principal } = useSession()
  const { grants } = principal
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          {roleLabel(grants)}
          <span className="font-normal text-muted">{summarizeGrants(grants)}</span>
        </span>
      }
      description="Grants decide what you can open and change; the server checks every request."
    >
      {grants.length ? (
        <Table label="Your grants">
          <thead>
            <tr>
              <Th>Where</Th>
              <Th>Allows</Th>
            </tr>
          </thead>
          <tbody>
            {grants.map((grant, index) => (
              <tr key={index}>
                <Td className="mono text-xs whitespace-nowrap">{describeScope(grant.scope)}</Td>
                <Td>
                  {grant.actions.includes('*') ? (
                    'Everything'
                  ) : (
                    <span className="flex flex-wrap gap-1">
                      {grant.actions.map((action) =>
                        action === '*' ? null : (
                          <Tag key={action} title={action}>
                            {actionLabels[action]}
                          </Tag>
                        ),
                      )}
                    </span>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <EmptyState title="No grants" description="Ask an admin for access." />
      )}
    </Panel>
  )
}
