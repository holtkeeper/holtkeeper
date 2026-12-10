import type { EffectiveSourceView, RepoRef } from '@holtkeeper/api'
import { useState } from 'react'

import { useEffectiveReviewRules } from '../../api/queries.ts'
import { formatCount } from '../../lib/format.ts'
import { includeStatusText, parseFiles } from '../../lib/review-rules.ts'
import { ErrorState, Notice, Placeholder, SideSheet, Tag, TextField } from '../../ui/index.ts'

const positions: readonly { id: EffectiveSourceView['position']; label: string }[] = [
  { id: 'before', label: 'Before the page' },
  { id: 'page', label: 'The page, top to bottom' },
  { id: 'after', label: 'After the page' },
]

function SourceRow({ source, index }: { source: EffectiveSourceView; index: number }) {
  const problem = source.status ? includeStatusText(source.status) : undefined
  return (
    <li className="flex gap-3 py-1.5">
      <span className="mono w-5 shrink-0 text-right text-xs text-dim">{index}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="mono text-[12.5px]">{source.label}</span>
          {source.background ? <Tag>background</Tag> : null}
          {source.otherRepo ? <Tag tone="info">other repository</Tag> : null}
          {source.implicit ? <Tag>not on the page</Tag> : null}
          {source.cut ? <Tag tone="warning">shortened</Tag> : null}
          {source.skipped ? <Tag>folders not touched</Tag> : null}
        </span>
        <span className="text-xs text-muted">
          {[
            source.line ? `line ${source.line}` : undefined,
            source.chars ? `${formatCount(source.chars)} characters` : undefined,
            source.reason,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {problem ? <span className="text-xs text-warning">{problem}</span> : null}
      </span>
    </li>
  )
}

/**
 * "What the bot reads": the sources of a review's rules block in reading order (before the page,
 * the page, after it) with how the order works, for the changed files given, and the block itself.
 */
export function WhatTheBotReadsSheet({ repo, onClose }: { repo: RepoRef; onClose: () => void }) {
  const [filesText, setFilesText] = useState('')
  const effective = useEffectiveReviewRules(repo, parseFiles(filesText))
  const data = effective.data
  let index = 0
  return (
    <SideSheet open onClose={onClose} title="What the bot reads" size="wide">
      <div className="flex flex-col gap-4">
        {data ? (
          <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-muted">
            {data.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
        <TextField
          label="Changed files"
          description="Nested REVIEW.md files and scoped rules count only for the files a merge request touches."
          value={filesText}
          onChange={setFilesText}
          placeholder="src/widgets/round.ts, docs/shapes.md"
          mono
        />
        {effective.isError ? <ErrorState error={effective.error} /> : null}
        {!data && effective.isPending ? <Placeholder className="h-40" /> : null}
        {data ? (
          <>
            {positions.map((position) => {
              const sources = data.order.filter((source) => source.position === position.id)
              if (!sources.length) return null
              return (
                <section key={position.id} aria-label={position.label} className="flex flex-col">
                  <h3 className="text-[10.5px] font-semibold tracking-wider text-dim uppercase">
                    {position.label}
                  </h3>
                  <ol>
                    {sources.map((source) => {
                      index++
                      return (
                        <SourceRow
                          key={`${source.position}:${source.label}:${source.line ?? ''}`}
                          source={source}
                          index={index}
                        />
                      )
                    })}
                  </ol>
                </section>
              )
            })}
            {data.warnings.length ? (
              <Notice tone="warning" title="Warnings">
                <ul className="list-disc pl-4">
                  {data.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            <details className="rounded-lg border border-line">
              <summary className="cursor-pointer px-3 py-2 text-xs font-medium">
                The rules block as the bot gets it
              </summary>
              {data.text ? (
                <pre className="mono max-h-[50vh] overflow-auto border-t border-line bg-raise p-3 text-xs whitespace-pre-wrap">
                  {data.text}
                </pre>
              ) : (
                <p className="border-t border-line px-3 py-2 text-xs text-muted">
                  The bot gets no rules for these files.
                </p>
              )}
            </details>
          </>
        ) : null}
      </div>
    </SideSheet>
  )
}
