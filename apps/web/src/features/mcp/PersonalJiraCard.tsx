import { CheckCircle2, ExternalLink, KeyRound, Unplug } from 'lucide-react'
import { useEffect, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useConnectMyJira, useDisconnectMyJira, useMyJira } from '../../api/queries.ts'
import { formatDate } from '../../lib/format.ts'
import { Button, Notice, Tag, TextField, buttonClass, notify } from '../../ui/index.ts'

export function PersonalJiraCard() {
  const jira = useMyJira()
  const connect = useConnectMyJira()
  const disconnect = useDisconnectMyJira()
  const [email, setEmail] = useState('')
  const [token, setToken] = useState('')
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    if (jira.data?.defaultEmail && !email) setEmail(jira.data.defaultEmail)
  }, [jira.data?.defaultEmail, email])

  if (!jira.data?.configured) return null
  const data = jira.data
  const isCloud = data.flavor === 'cloud'
  const showForm = !data.connected || editing

  const handleSave = () => {
    connect.mutate(
      {
        ...(email.trim() ? { email: email.trim() } : {}),
        token: token.trim(),
      },
      {
        onSuccess: (updated) => {
          setToken('')
          setEditing(false)
          notify.success(
            'Jira token connected',
            updated.account ? `Signed in as ${updated.account.displayName}.` : undefined,
          )
        },
        onError: (error) => notify.error('Could not verify Jira token', messageOf(error)),
      },
    )
  }

  return (
    <section
      id="jira"
      aria-label="Personal Jira & Confluence token"
      className="flex flex-col rounded-[10px] border border-line"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2.5">
        <KeyRound className="size-3.5 text-muted" />
        <h3 className="text-[13px] font-semibold">Personal Jira & Confluence token</h3>
        <span className="text-xs text-muted">
          For reading and editing Jira tasks and Confluence pages via MCP as yourself
        </span>
        <div className="ms-auto flex items-center gap-2">
          {data.connected ? (
            <Tag tone="success">
              <CheckCircle2 className="size-3" />
              Connected{data.account ? ` · ${data.account.displayName}` : ''}
            </Tag>
          ) : (
            <Tag tone="default">Read-only fallback</Tag>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-3 px-3.5 py-3 text-[12.5px]">
        {data.connected && !editing ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span>
                MCP Jira requests run as{' '}
                <strong className="font-medium text-foreground">
                  {data.account?.displayName ?? 'your Jira account'}
                </strong>
                {data.account?.email ? ` (${data.account.email})` : ''} on{' '}
                <span className="mono">{data.siteUrl}</span>.
              </span>
              {data.connectedAt ? (
                <span className="text-xs text-muted">
                  Connected on {formatDate(data.connectedAt)}. Encrypted at rest.
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onPress={() => setEditing(true)}>
                Replace token
              </Button>
              <Button
                variant="ghost"
                size="sm"
                isPending={disconnect.isPending}
                onPress={() =>
                  disconnect.mutate(undefined, {
                    onSuccess: () => notify.success('Personal Jira token removed'),
                    onError: (err) => notify.error('Disconnect failed', messageOf(err)),
                  })
                }
              >
                <Unplug className="size-3.5" />
                Disconnect
              </Button>
            </div>
          </div>
        ) : (
          <>
            {!data.connected ? (
              <Notice tone="accent" title="How Jira works over MCP without a personal token">
                Reading Jira tasks and comments works out of the box through Holtkeeper’s technical
                account
                {data.fallbackAccount ? ` (matched to ${data.fallbackAccount.displayName})` : ''},
                scoped to active boards
                {data.fallbackProjects.length
                  ? ` (${data.fallbackProjects.join(', ')})`
                  : ' (no active project boards yet)'}
                . Connect your own Atlassian token to unlock your full Jira permissions, Confluence
                search/reading/editing and write actions (creating tasks, assigning colleagues,
                transitions, comments and attachments).
              </Notice>
            ) : null}

            <div className="rounded-lg border border-line bg-raise px-3 py-2.5 text-xs text-muted">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="font-medium text-foreground">
                  How to create a {isCloud ? 'Jira Cloud API token' : 'Jira Personal Access Token'}
                </strong>
                {data.tokenHelpUrl ? (
                  <a
                    href={data.tokenHelpUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={buttonClass('secondary', 'sm')}
                  >
                    Open Jira token settings
                    <ExternalLink className="size-3" />
                  </a>
                ) : null}
              </div>
              {isCloud ? (
                <ol className="mt-1.5 list-decimal space-y-0.5 ps-4">
                  <li>
                    Open Atlassian Account Security → <strong>API tokens</strong> and click{' '}
                    <strong>Create API token</strong>.
                  </li>
                  <li>
                    Name it <code>Holtkeeper MCP</code>, copy the generated secret and paste it
                    below with your Atlassian email.
                  </li>
                </ol>
              ) : (
                <ol className="mt-1.5 list-decimal space-y-0.5 ps-4">
                  <li>
                    Open your Jira Profile (<span className="mono">{data.siteUrl}</span>) →{' '}
                    <strong>Personal Access Tokens</strong>.
                  </li>
                  <li>
                    Click <strong>Create token</strong>, name it <code>Holtkeeper MCP</code> and
                    paste the token below.
                  </li>
                </ol>
              )}
            </div>

            {showForm ? (
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_1.3fr_auto]">
                <TextField
                  label={isCloud ? 'Atlassian email' : 'Username or email (optional for PAT)'}
                  value={email}
                  onChange={setEmail}
                  placeholder="you@example.com"
                />
                <TextField
                  label={isCloud ? 'Jira API token' : 'Personal Access Token'}
                  type="password"
                  value={token}
                  onChange={setToken}
                  placeholder={isCloud ? 'ATATT3xFfGF0...' : 'Paste your Jira PAT'}
                />
                <div className="flex items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    isPending={connect.isPending}
                    isDisabled={!token.trim() || (isCloud && !email.trim())}
                    onPress={handleSave}
                  >
                    Verify & save
                  </Button>
                  {editing ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={() => {
                        setEditing(false)
                        setToken('')
                      }}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  )
}
