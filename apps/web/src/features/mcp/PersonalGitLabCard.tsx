import { CheckCircle2, ExternalLink, GitBranch, Unplug } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useConnectMyGitLabPat, useDisconnectMyGitLab, useMyGitLab } from '../../api/queries.ts'
import { formatDate } from '../../lib/format.ts'
import { Button, Notice, Tag, TextField, buttonClass, notify } from '../../ui/index.ts'

export function PersonalGitLabCard() {
  const gitlab = useMyGitLab()
  const connectPat = useConnectMyGitLabPat()
  const disconnect = useDisconnectMyGitLab()
  const [pat, setPat] = useState('')
  const [showPat, setShowPat] = useState(false)

  if (!gitlab.data?.available) return null
  const data = gitlab.data

  const handleSavePat = () => {
    connectPat.mutate(
      { token: pat.trim() },
      {
        onSuccess: (updated) => {
          setPat('')
          setShowPat(false)
          notify.success(
            'GitLab token connected',
            updated.username ? `Actions now run as @${updated.username}.` : undefined,
          )
        },
        onError: (error) => notify.error('Could not verify GitLab token', messageOf(error)),
      },
    )
  }

  return (
    <section
      id="gitlab"
      aria-label="Personal GitLab access"
      className="flex flex-col rounded-[10px] border border-line"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2.5">
        <GitBranch className="size-3.5 text-muted" />
        <h3 className="text-[13px] font-semibold">Personal GitLab access</h3>
        <span className="text-xs text-muted">
          Post MCP code review replies and resolve threads directly as yourself
        </span>
        <div className="ms-auto flex items-center gap-2">
          {data.connected ? (
            <Tag tone="success">
              <CheckCircle2 className="size-3" />
              Connected{data.username ? ` · @${data.username}` : ''}
            </Tag>
          ) : data.expired ? (
            <Tag tone="warning">Token expired</Tag>
          ) : (
            <Tag tone="default">Bot proxy fallback</Tag>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-3 px-3.5 py-3 text-[12.5px]">
        {data.connected ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span>
                Review thread replies and resolve actions over MCP run directly as{' '}
                <strong className="font-medium text-foreground">
                  {data.username ? `@${data.username}` : 'your GitLab account'}
                </strong>{' '}
                ({data.source === 'oauth' ? 'GitLab OAuth' : 'Personal Access Token'}).
              </span>
              {data.connectedAt ? (
                <span className="text-xs text-muted">
                  Connected on {formatDate(data.connectedAt)}. Encrypted at rest.
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {data.canOAuth && data.oauthUrl ? (
                <a href={data.oauthUrl} className={buttonClass('secondary', 'sm')}>
                  Reconnect OAuth
                </a>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                isPending={disconnect.isPending}
                onPress={() =>
                  disconnect.mutate(undefined, {
                    onSuccess: () => notify.success('Personal GitLab access removed'),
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
            <Notice
              tone={data.expired ? 'warning' : 'accent'}
              title={data.expired ? 'GitLab token expired' : 'Act directly as your GitLab account'}
            >
              {data.expired
                ? 'Reconnect your GitLab account so MCP replies and thread resolutions continue running under your own identity.'
                : 'Without a personal GitLab token, MCP review thread replies are posted via Holtkeeper’s bot account with your name attached. Authorize write access to reply and resolve threads natively as yourself.'}
            </Notice>
            <div className="flex flex-wrap items-center gap-2">
              {data.canOAuth && data.oauthUrl ? (
                <a href={data.oauthUrl} className={buttonClass('primary', 'sm')}>
                  Authorize GitLab write access
                  <ExternalLink className="size-3" />
                </a>
              ) : null}
              <Button
                variant={data.canOAuth ? 'secondary' : 'primary'}
                size="sm"
                onPress={() => setShowPat((prev) => !prev)}
              >
                {showPat ? 'Hide PAT form' : 'Use Personal Access Token'}
              </Button>
            </div>
            {showPat ? (
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
                <TextField
                  label="GitLab Personal Access Token (api scope)"
                  type="password"
                  value={pat}
                  onChange={setPat}
                  placeholder="glpat-..."
                />
                <Button
                  variant="primary"
                  size="sm"
                  isPending={connectPat.isPending}
                  isDisabled={!pat.trim()}
                  onPress={handleSavePat}
                >
                  Verify & save
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  )
}
