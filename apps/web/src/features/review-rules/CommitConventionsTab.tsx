import type { CommitConventionsCheckResult, RepoRef } from '@holtkeeper/api'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useCommitConventions } from '../../api/queries.ts'
import { useCheckCommitConventions } from '../../api/settings-analyzers.ts'
import { plural } from '../../lib/format.ts'
import { repoKey } from '../../lib/repo.ts'
import { pushRulesLabel } from '../../lib/review-rules.ts'
import { Button, ErrorState, Markdown, Panel, Placeholder, Tag, TextField } from '../../ui/index.ts'

function TryMessage({ repo }: { repo: string }) {
  const [message, setMessage] = useState('')
  const [branch, setBranch] = useState('')
  const check = useCheckCommitConventions()
  const result: CommitConventionsCheckResult | undefined = check.data
  const reset = () => check.reset()
  return (
    <Panel variant="flush" title="Try a message">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            label="Commit message"
            value={message}
            onChange={(next) => {
              setMessage(next)
              reset()
            }}
            mono
            placeholder="feat(widget): [ABC-123] add the round shape"
            className="min-w-64 flex-1"
          />
          <TextField
            label="Branch"
            value={branch}
            onChange={(next) => {
              setBranch(next)
              reset()
            }}
            mono
            placeholder="feature/ABC-123-round-widget"
            className="w-64"
          />
          <Button
            size="sm"
            isDisabled={(!message.trim() && !branch.trim()) || check.isPending}
            onPress={() =>
              check.mutate({
                repo,
                ...(message.trim() ? { message } : {}),
                ...(branch.trim() ? { branch } : {}),
              })
            }
          >
            Check
          </Button>
        </div>
        {check.isError ? (
          <span className="text-xs text-danger">{messageOf(check.error)}</span>
        ) : null}
        {result ? (
          result.problems.length ? (
            <ul className="flex flex-col gap-0.5 text-xs">
              {result.problems.map((problem) => (
                <li key={`${problem.target}:${problem.rule}:${problem.message}`}>
                  <Tag tone={problem.severity === 'error' ? 'danger' : 'warning'}>
                    {problem.severity === 'error' ? 'Fails' : 'Unusual'}
                  </Tag>{' '}
                  {problem.message}
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-xs text-success">Passes every known rule.</span>
          )
        ) : null}
      </div>
    </Panel>
  )
}

/**
 * The hub's Commit conventions tab: the conventions derived from the default branch history and
 * the forge's push rules (nothing to edit), and a field that checks a commit message and branch
 * name against them.
 */
export function CommitConventionsTab({ repo }: { repo: RepoRef }) {
  const query = useCommitConventions(repo)
  if (query.isError) return <ErrorState error={query.error} />
  if (query.isPending) return <Placeholder className="h-48" />
  const conventions = query.data
  return (
    <div className="flex flex-col gap-5">
      <Panel
        variant="flush"
        title="Commit conventions"
        description="Derived from the default branch history and the forge's push rules; the bots that write commits follow them."
        actions={
          conventions ? (
            <span className="flex flex-wrap gap-1.5">
              {conventions.historyCommits !== undefined ? (
                <Tag>History: {plural(conventions.historyCommits, 'commit')}</Tag>
              ) : null}
              <Tag tone={conventions.pushRules === 'denied' ? 'warning' : 'default'}>
                {pushRulesLabel(conventions.pushRules)}
              </Tag>
            </span>
          ) : null
        }
      >
        {conventions?.text ? (
          <Markdown text={conventions.text} className="text-[12.5px]" />
        ) : (
          <p className="text-sm text-muted">
            {conventions ? 'No conventions found.' : 'Not derived yet.'}
          </p>
        )}
      </Panel>
      <TryMessage repo={repoKey(repo)} />
    </div>
  )
}
