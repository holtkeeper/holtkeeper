import type { PageSuggestionView, RepoRef, ReviewRulesPageView } from '@holtkeeper/api'
import type { PageBlockId } from '@holtkeeper/rules'
import { AtSign, History, ListOrdered } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { ApiError, messageOf } from '../../api/client.ts'
import { useReviewRuleMutations, useRulesPage } from '../../api/queries.ts'
import { formatDateTime, formatRelative, plural } from '../../lib/format.ts'
import {
  Button,
  CopyButton,
  ErrorState,
  Kbd,
  Notice,
  Placeholder,
  Tag,
  notify,
} from '../../ui/index.ts'
import { DirectiveCard, type PickedInfo, SuggestionCard } from './cards.tsx'
import { DefaultsPanel } from './DefaultsPanel.tsx'
import type { PlacedSuggestion } from './editor/extensions.ts'
import { directiveRanges, lineEndOffset } from './editor/page-lines.ts'
import { type RulesEditorController, RulesEditor } from './editor/RulesEditor.tsx'
import { HistorySheet } from './HistorySheet.tsx'
import { ImageChecksPanel } from './ImageChecksPanel.tsx'
import { IncludePicker } from './IncludePicker.tsx'
import { WhatTheBotReadsSheet } from './WhatTheBotReadsSheet.tsx'

type Panel = PageBlockId | 'history' | 'reads'

const normalize = (text: string) => text.replace(/\r\n?/g, '\n')

const problemsOf = (body: unknown): { line: number; message: string }[] => {
  if (typeof body !== 'object' || body === null || !('problems' in body)) return []
  const { problems } = body
  if (!Array.isArray(problems)) return []
  return problems.flatMap((item: unknown) =>
    typeof item === 'object' &&
    item !== null &&
    'line' in item &&
    'message' in item &&
    typeof item.line === 'number' &&
    typeof item.message === 'string'
      ? [{ line: item.line, message: item.message }]
      : [],
  )
}

const placementsOf = (
  text: string,
  suggestions: readonly PageSuggestionView[],
): PlacedSuggestion[] =>
  suggestions.map((item) => ({
    id: item.id,
    pos: lineEndOffset(text, item.anchor.afterLine),
    ...(item.anchor.afterLine <= 0 && { before: true }),
  }))

function savedLine(view: ReviewRulesPageView): string {
  if (!view.stored) return 'Not saved yet: computed from the repository'
  if (!view.updatedAt) return `Version ${view.version}`
  const who = view.updatedByName ?? view.updatedBy
  return `Saved ${formatRelative(view.updatedAt)}${who ? ` by ${who}` : ''}`
}

function RulesPage({
  repo,
  view,
  section,
  line,
  reload,
}: {
  repo: RepoRef
  view: ReviewRulesPageView
  section: string | undefined
  line: string | undefined
  reload: () => Promise<ReviewRulesPageView | undefined>
}) {
  const mutations = useReviewRuleMutations(repo)
  const editor = useRef<RulesEditorController | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const hintId = useId()
  const [base, setBase] = useState(() => ({ version: view.version, text: normalize(view.text) }))
  const [text, setText] = useState(base.text)
  const [applied, setApplied] = useState<string[]>([])
  const [rejecting, setRejecting] = useState<string | undefined>(undefined)
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [problems, setProblems] = useState<{ line: number; message: string }[]>([])
  const [conflict, setConflict] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [picked, setPicked] = useState<ReadonlyMap<string, PickedInfo>>(new Map())
  const [panel, setPanel] = useState<Panel | undefined>(
    section === 'image-checks' || section === 'defaults' ? section : undefined,
  )
  const [picker, setPicker] = useState<{ range: { from: number; to: number }; top: number }>()
  const dirty = text !== base.text || applied.length > 0
  const canManage = view.canManage

  const infoByRaw = useMemo(
    () => new Map(view.directives.map((item) => [item.raw.replace(/\r$/, '').trim(), item])),
    [view.directives],
  )
  const suggestionsById = useMemo(
    () => new Map(view.suggestions.map((item) => [item.id, item])),
    [view.suggestions],
  )
  const open = view.suggestions.filter((item) => !applied.includes(item.id) && !gone.has(item.id))
  const onPage = useMemo(
    () => new Set(picker ? directiveRanges(text).map((range) => range.raw.trim()) : []),
    [picker, text],
  )

  useEffect(() => {
    const incoming = normalize(view.text)
    const controller = editor.current
    if (!controller) return
    if (view.version === base.version && incoming === base.text) {
      const ids = new Set(view.suggestions.map((item) => item.id))
      const shown = controller.suggestionIds()
      for (const id of shown) if (!ids.has(id)) controller.dropSuggestion(id)
      if (controller.text() === base.text) {
        const missing = view.suggestions.filter(
          (item) => !shown.includes(item.id) && !applied.includes(item.id) && !gone.has(item.id),
        )
        if (missing.length)
          controller.setSuggestions([
            ...placementsOf(base.text, view.suggestions).filter((item) => shown.includes(item.id)),
            ...placementsOf(base.text, missing),
          ])
      }
      return
    }
    if (dirty) return
    controller.reset(incoming, placementsOf(incoming, view.suggestions))
    setBase({ version: view.version, text: incoming })
    setText(incoming)
  }, [view, base, dirty, applied, gone])

  useEffect(() => {
    const target = Number(line)
    const timer = setTimeout(() => {
      if (target > 0) editor.current?.goToLine(target)
      else if (section === 'suggestions')
        surface.current
          ?.querySelector('[data-suggestion]')
          ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 150)
    return () => clearTimeout(timer)
  }, [line, section])

  const save = () => {
    const controller = editor.current
    if (!canManage || !controller || mutations.savePage.isPending) return
    const current = controller.text()
    mutations.savePage.mutate(
      {
        text: current,
        expectedVersion: base.version,
        ...(applied.length && { appliedProposalIds: applied }),
      },
      {
        onSuccess: (saved) => {
          const stored = normalize(saved.text)
          setBase({ version: saved.version, text: stored })
          setApplied([])
          setProblems([])
          setConflict(false)
          setPicked(new Map())
          if (stored !== current) controller.reset(stored, placementsOf(stored, saved.suggestions))
          else setText(stored)
          notify.success('Rules saved')
        },
        onError: (error) => {
          if (error instanceof ApiError && error.status === 409) {
            setConflict(true)
            return
          }
          if (error instanceof ApiError && error.status === 400) {
            const found = problemsOf(error.body)
            setProblems(found)
            controller.setProblems(found.map((problem) => problem.line))
          }
          notify.error('Not saved', messageOf(error))
        },
      },
    )
  }

  const discard = () => {
    editor.current?.reset(
      base.text,
      placementsOf(
        base.text,
        view.suggestions.filter((item) => !gone.has(item.id)),
      ),
    )
    setApplied([])
    setProblems([])
  }

  const reloadLatest = async () => {
    const latest = await reload()
    if (!latest) return
    const incoming = normalize(latest.text)
    editor.current?.reset(incoming, placementsOf(incoming, latest.suggestions))
    setBase({ version: latest.version, text: incoming })
    setText(incoming)
    setApplied([])
    setConflict(false)
  }

  const openPicker = (range: { from: number; to: number }) => {
    const coords = editor.current?.coordsAt(range.from)
    setPicker({ range, top: (coords?.top ?? 0) + 6 })
  }

  const activate = (raw: string) => {
    const trimmed = raw.trim()
    if (trimmed === '@@defaults') setPanel('defaults')
    else if (trimmed === '@@image-checks') setPanel('image-checks')
    else
      setExpanded((current) => {
        const next = new Set(current)
        if (next.has(raw)) next.delete(raw)
        else next.add(raw)
        return next
      })
  }

  const reject = (id: string) => {
    setRejecting(id)
    mutations.setStatus.mutate(
      { ids: [id], status: 'dropped' },
      {
        onSuccess: () => {
          editor.current?.dropSuggestion(id)
          setGone((current) => new Set([...current, id]))
        },
        onError: (error) => notify.error('Not rejected', messageOf(error)),
        onSettled: () => setRejecting(undefined),
      },
    )
  }

  const renderHost = (
    spec: { kind: 'directive'; raw: string } | { kind: 'suggestion'; id: string },
    element: HTMLElement,
  ) => {
    if (spec.kind === 'suggestion') {
      const item = suggestionsById.get(spec.id)
      if (!item) return null
      return (
        <SuggestionCard
          item={item}
          canManage={canManage}
          isRejecting={rejecting === item.id}
          onAccept={() => {
            editor.current?.acceptSuggestion(item.id, item.insert)
            setApplied((current) => [...current, item.id])
          }}
          onReject={() => reject(item.id)}
        />
      )
    }
    const key = spec.raw.trim()
    return (
      <DirectiveCard
        raw={spec.raw}
        repo={repo}
        view={view}
        info={infoByRaw.get(key)}
        picked={picked.get(key)}
        expanded={expanded.has(spec.raw)}
        onToggle={() => activate(spec.raw)}
        onOpenBlock={setPanel}
        onRemove={canManage ? () => editor.current?.removeDirective(element) : undefined}
      />
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="text-[15px] font-semibold">Review rules</h2>
        <span
          className="text-xs text-muted"
          title={view.updatedAt && formatDateTime(view.updatedAt)}
        >
          {savedLine(view)}
        </span>
        {!canManage ? <Tag>Read only</Tag> : null}
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {open.length ? (
            <Button
              size="sm"
              variant="ghost"
              onPress={() =>
                surface.current
                  ?.querySelector('[data-suggestion]')
                  ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
              }
            >
              <span aria-hidden className="size-1.5 rounded-full bg-warning" />
              {plural(open.length, 'suggestion')}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onPress={() => setPanel('history')}>
            <History className="size-3.5" />
            History
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setPanel('reads')}>
            <ListOrdered className="size-3.5" />
            What the bot reads
          </Button>
          {canManage ? (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                const range = editor.current?.cursor()
                if (range) openPicker(range)
              }}
            >
              <AtSign className="size-3.5" />
              Include
            </Button>
          ) : null}
          {canManage && dirty ? (
            <>
              <Button size="sm" variant="ghost" onPress={discard}>
                Discard
              </Button>
              <Button
                size="sm"
                variant="primary"
                onPress={save}
                isPending={mutations.savePage.isPending}
              >
                Save
              </Button>
            </>
          ) : null}
        </span>
      </div>
      {conflict ? (
        <Notice tone="warning" title="Someone saved a newer version">
          <span className="flex flex-wrap items-center gap-2">
            Reload to see it; copy your text first to keep your changes.
            <CopyButton text={() => editor.current?.text() ?? text}>Copy my text</CopyButton>
            <Button size="sm" variant="secondary" onPress={() => void reloadLatest()}>
              Reload
            </Button>
          </span>
        </Notice>
      ) : null}
      {problems.length ? (
        <Notice tone="danger" title="Lines that cannot be saved">
          <ul className="flex flex-col gap-0.5">
            {problems.map((problem) => (
              <li key={`${problem.line}:${problem.message}`}>
                <button
                  type="button"
                  className="text-left hover:underline"
                  onClick={() => editor.current?.goToLine(problem.line)}
                >
                  Line {problem.line}: {problem.message}
                </button>
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {view.warnings.length ? (
        <Notice tone="warning" title={plural(view.warnings.length, 'warning')}>
          <ul className="flex flex-col gap-0.5">
            {view.warnings.map((warning) => (
              <li key={`${warning.line ?? ''}:${warning.message}`}>
                {warning.line ? `Line ${warning.line}: ` : ''}
                {warning.message}
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      <div ref={surface} className="relative rounded-xl border border-line bg-panel">
        <RulesEditor
          key={canManage ? 'edit' : 'read'}
          initial={base.text}
          readOnly={!canManage}
          label="Review rules"
          describedBy={hintId}
          controllerRef={editor}
          callbacks={{
            onChange: setText,
            onPick: openPicker,
            onActivate: activate,
            onSave: save,
          }}
          renderHost={renderHost}
        />
        {picker ? (
          <IncludePicker
            repo={repo}
            top={picker.top}
            onPage={onPage}
            onInclude={(directive, info) => {
              editor.current?.placeDirective(picker.range, directive)
              if (info) setPicked((current) => new Map(current).set(directive, info))
              setPicker(undefined)
            }}
            onClose={() => {
              setPicker(undefined)
              editor.current?.focus()
            }}
          />
        ) : null}
      </div>
      <p id={hintId} className="text-xs text-muted">
        Type <Kbd>@</Kbd> to include a file from this or another repository, or a Holtkeeper block.
        The bot reads this page from top to bottom; where two places disagree, the later one wins.
        {canManage ? (
          <>
            {' '}
            <Kbd>Ctrl</Kbd>+<Kbd>S</Kbd> or <Kbd>⌘</Kbd>+<Kbd>S</Kbd> saves.
          </>
        ) : null}
      </p>
      {panel === 'defaults' ? (
        <DefaultsPanel repo={repo} onClose={() => setPanel(undefined)} />
      ) : null}
      {panel === 'image-checks' ? (
        <ImageChecksPanel
          key={JSON.stringify(view.assets)}
          view={view}
          onClose={() => setPanel(undefined)}
        />
      ) : null}
      {panel === 'history' ? (
        <HistorySheet
          repo={repo}
          canManage={canManage}
          onRestore={(restored) =>
            editor.current?.reset(normalize(restored), placementsOf(normalize(restored), open))
          }
          onClose={() => setPanel(undefined)}
        />
      ) : null}
      {panel === 'reads' ? (
        <WhatTheBotReadsSheet repo={repo} onClose={() => setPanel(undefined)} />
      ) : null}
    </div>
  )
}

/**
 * The hub's Rules tab: the repository's review rules as one editable page. Include and block
 * lines show as cards (Holtkeeper defaults and Image checks open their panels; files of this or
 * another repository show a preview), suggestions sit next to the rule they belong to with Accept
 * and Reject, `@` opens the include picker, and the header has History and What the bot reads.
 * `section` opens `image-checks` or `defaults`, or scrolls to the first suggestion; `line` moves
 * to a page line. Changing anything needs `canManage`.
 */
export function RulesTab({
  repo,
  section,
  line,
}: {
  repo: RepoRef
  section?: string | undefined
  line?: string | undefined
}) {
  const page = useRulesPage(repo)
  if (page.isError) return <ErrorState error={page.error} />
  if (!page.data) return <Placeholder className="h-96" />
  return (
    <RulesPage
      repo={repo}
      view={page.data}
      section={section}
      line={line}
      reload={async () => (await page.refetch()).data}
    />
  )
}
