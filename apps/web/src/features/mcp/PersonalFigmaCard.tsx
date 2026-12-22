import { CheckCircle2, ExternalLink, PenTool, RefreshCw, Unplug } from 'lucide-react'
import { useEffect, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useConnectMyFigma,
  useDisconnectMyFigma,
  useMyFigma,
  useReindexMyFigma,
} from '../../api/queries.ts'
import { formatDate } from '../../lib/format.ts'
import { Button, Notice, Tag, TextField, buttonClass, notify } from '../../ui/index.ts'

export function PersonalFigmaCard() {
  const figma = useMyFigma()
  const connect = useConnectMyFigma()
  const reindex = useReindexMyFigma()
  const disconnect = useDisconnectMyFigma()
  const [token, setToken] = useState('')
  const [teamsInput, setTeamsInput] = useState('')
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    if (!figma.data) return
    if (!editing) {
      const combined = [
        ...figma.data.teamIds,
        ...figma.data.projectIds.map((id) => `project:${id}`),
      ]
      setTeamsInput(combined.join(', '))
    }
  }, [figma.data, editing])

  const data = figma.data
  if (!data) return null
  const showForm = !data.connected || editing

  const handleSave = () => {
    const teamIds = teamsInput
      .split(/[\s,]+/u)
      .map((s) => s.trim())
      .filter(Boolean)
    connect.mutate(
      {
        ...(token.trim() ? { token: token.trim() } : {}),
        teamIds,
      },
      {
        onSuccess: (updated) => {
          setToken('')
          setEditing(false)
          notify.success(
            data.connected && !token.trim() ? 'Figma teams updated' : 'Figma token connected',
            updated.account ? `Signed in as ${updated.account.handle}.` : undefined,
          )
        },
        onError: (error) => notify.error('Could not verify Figma settings', messageOf(error)),
      },
    )
  }

  return (
    <section
      id="figma"
      aria-label="Personal Figma token"
      className="flex flex-col rounded-[10px] border border-line"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3.5 py-2.5">
        <PenTool className="size-3.5 text-muted" />
        <h3 className="text-[13px] font-semibold">Personal Figma token</h3>
        <span className="text-xs text-muted">
          Inspect designs, styles, tokens, previews and SVG exports over MCP and inside Jira cards
        </span>
        <div className="ms-auto flex items-center gap-2">
          {data.connected ? (
            <Tag tone="success">
              <CheckCircle2 className="size-3" />
              Connected{data.account ? ` · ${data.account.handle}` : ''}
            </Tag>
          ) : (
            <Tag tone="default">Not connected</Tag>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-3 px-3.5 py-3 text-[12.5px]">
        {data.connected && !editing ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span>
                MCP Figma requests run as{' '}
                <strong className="font-medium text-foreground">
                  {data.account?.handle ?? 'your Figma account'}
                </strong>
                {data.account?.email ? ` (${data.account.email})` : ''}.
              </span>
              <span className="text-xs text-muted">
                {data.connectedAt ? `Connected on ${formatDate(data.connectedAt)}. ` : ''}
                {data.teamIds.length > 0 || data.projectIds.length > 0
                  ? `Search scope: ${data.teamIds.length} team(s), ${data.projectIds.length} project(s). `
                  : 'No teams configured yet (only recent/linked files are searched). '}
                {data.recentFiles.length} remembered file(s).
                {data.indexStatus
                  ? ` Indexed ${data.indexStatus.indexedFiles} of ${data.indexStatus.trackedFiles} file(s)${data.indexStatus.lastIndexedAt ? ` (${formatDate(data.indexStatus.lastIndexedAt)})` : ''}.`
                  : ''}{' '}
                Encrypted at rest.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                isPending={reindex.isPending}
                onPress={() =>
                  reindex.mutate(undefined, {
                    onSuccess: (updated) =>
                      notify.success(
                        'Figma index synced',
                        updated.indexStatus
                          ? `Indexed ${updated.indexStatus.indexedFiles} of ${updated.indexStatus.trackedFiles} file(s).`
                          : undefined,
                      ),
                    onError: (err) => notify.error('Figma sync failed', messageOf(err)),
                  })
                }
              >
                <RefreshCw className="size-3.5" />
                Sync index
              </Button>
              <Button variant="secondary" size="sm" onPress={() => setEditing(true)}>
                Edit teams / token
              </Button>
              <Button
                variant="ghost"
                size="sm"
                isPending={disconnect.isPending}
                onPress={() =>
                  disconnect.mutate(undefined, {
                    onSuccess: () => notify.success('Personal Figma token removed'),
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
              <Notice tone="accent" title="Why connect a personal Figma token">
                Connecting your token lets agents inspect frames, convert Auto Layout to CSS, pull
                tokens and SVG/PNG assets, search across your teams and show live design previews
                directly inside Jira MCP App cards.
              </Notice>
            ) : null}

            <div className="rounded-lg border border-line bg-raise px-3 py-2.5 text-xs text-muted">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="font-medium text-foreground">
                  How to create a Figma Personal Access Token
                </strong>
                <a
                  href={data.tokenHelpUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonClass('secondary', 'sm')}
                >
                  Open Figma token docs
                  <ExternalLink className="size-3" />
                </a>
              </div>
              <ol className="mt-1.5 list-decimal space-y-0.5 ps-4">
                <li>
                  Open Figma → <strong>Settings → Security → Personal access tokens</strong> and
                  click <strong>Generate new token</strong>.
                </li>
                <li>
                  Grant <code>file_content:read</code>, <code>file_comments:read</code>, and
                  optionally <code>file_variables:read</code> and <code>library_content:read</code>.
                </li>
                <li>
                  Paste team or project URLs/IDs below so global file search covers your workspace.
                </li>
              </ol>
            </div>

            {showForm ? (
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_1.2fr_auto]">
                <TextField
                  label={
                    data.connected
                      ? 'New Figma token (leave blank to keep current)'
                      : 'Figma Personal Access Token'
                  }
                  type="password"
                  value={token}
                  onChange={setToken}
                  placeholder="figd_..."
                />
                <TextField
                  label="Team or project URLs / IDs (optional)"
                  value={teamsInput}
                  onChange={setTeamsInput}
                  placeholder="123456789, https://www.figma.com/files/team/..."
                />
                <div className="flex items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    isPending={connect.isPending}
                    isDisabled={!data.connected && !token.trim()}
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
