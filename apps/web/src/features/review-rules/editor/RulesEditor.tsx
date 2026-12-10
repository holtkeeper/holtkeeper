import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal } from 'react-dom'

import {
  type PlacedSuggestion,
  type RulesEditorCallbacks,
  directivesField,
  dropSuggestion,
  removeDirectiveAt,
  rulesExtensions,
  setProblemLines,
  setSuggestions,
  suggestionsField,
} from './extensions.ts'
import { placeDirective } from './page-lines.ts'
import { type HostSpec, createWidgetHosts } from './widget-hosts.ts'

/** What the Rules tab can do with the editor besides typing. */
export interface RulesEditorController {
  text(): string
  /** Replaces the whole text (reload, discard, restore) and the suggestion cards. */
  reset(text: string, suggestions: readonly PlacedSuggestion[]): void
  /** Replaces the suggestion cards, keeping the text. */
  setSuggestions(suggestions: readonly PlacedSuggestion[]): void
  /** Ids of the suggestion cards shown. */
  suggestionIds(): string[]
  dropSuggestion(id: string): void
  /** Puts `insert` on a new line after the suggestion's anchor line and removes its card. */
  acceptSuggestion(id: string, insert: string): void
  /** Replaces `range` (the typed `@`, or an empty range at the cursor) with an include line. */
  placeDirective(range: { from: number; to: number }, directive: string): void
  /** Removes the include or block line a card is drawn for. */
  removeDirective(card: HTMLElement): void
  /** The 1-based line a card is drawn for. */
  lineOf(card: HTMLElement): number | undefined
  setProblems(lines: readonly number[]): void
  /** Moves the cursor to the start of a 1-based line and scrolls it into view. */
  goToLine(line: number): void
  /**
   * Scrolls the card of suggestion `id`, or the first one on the page, into view, even when it is
   * not drawn yet.
   */
  scrollToSuggestion(id?: string): void
  /** The cursor, as an empty range for the picker's toolbar button. */
  cursor(): { from: number; to: number }
  /** Where `pos` is drawn, relative to the editor's box. */
  coordsAt(pos: number): { top: number; left: number } | undefined
  focus(): void
}

/**
 * The rules page editor: one CodeMirror document holding the page text exactly as stored, with
 * include and block lines drawn as cards and suggestions as cards after their anchor lines. Cards
 * are React nodes `renderHost` returns, mounted as portals so they keep the app's context.
 * `initial` is read once; later text comes in through the controller.
 */
export function RulesEditor({
  initial,
  readOnly,
  label,
  describedBy,
  callbacks,
  controllerRef,
  renderHost,
}: {
  initial: string
  readOnly: boolean
  label: string
  describedBy: string
  callbacks: RulesEditorCallbacks
  controllerRef: RefObject<RulesEditorController | null>
  renderHost: (spec: HostSpec, element: HTMLElement) => ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const latest = useRef(callbacks)
  latest.current = callbacks
  const [hosts] = useState(createWidgetHosts)
  const mounted = useSyncExternalStore(hosts.subscribe, hosts.snapshot, hosts.snapshot)
  const [setup] = useState(() => ({ initial, readOnly, label, describedBy }))

  useEffect(() => {
    const editor = new EditorView({
      state: EditorState.create({
        doc: setup.initial,
        extensions: rulesExtensions({
          hosts,
          callbacks: latest,
          readOnly: setup.readOnly,
          label: setup.label,
          describedBy: setup.describedBy,
        }),
      }),
    })
    box.current?.append(editor.dom)
    view.current = editor
    return () => {
      editor.destroy()
      view.current = null
    }
  }, [hosts, setup])

  useEffect(() => {
    view.current?.requestMeasure()
  })

  useImperativeHandle(controllerRef, (): RulesEditorController => {
    const current = () => view.current
    const posOf = (card: HTMLElement) => {
      const editor = current()
      if (!editor) return undefined
      try {
        return editor.posAtDOM(card)
      } catch {
        return undefined
      }
    }
    return {
      text: () => current()?.state.doc.toString() ?? '',
      reset(text, suggestions) {
        const editor = current()
        if (!editor) return
        editor.dispatch({
          changes: { from: 0, to: editor.state.doc.length, insert: text },
          effects: setSuggestions.of([...suggestions]),
          selection: EditorSelection.cursor(0),
        })
      },
      setSuggestions(suggestions) {
        current()?.dispatch({ effects: setSuggestions.of([...suggestions]) })
      },
      suggestionIds: () =>
        current()
          ?.state.field(suggestionsField)
          .map((item) => item.id) ?? [],
      dropSuggestion(id) {
        current()?.dispatch({ effects: dropSuggestion.of(id) })
      },
      acceptSuggestion(id, insert) {
        const editor = current()
        const placed = editor?.state.field(suggestionsField).find((item) => item.id === id)
        if (!editor || !placed) return
        const line = editor.state.doc.lineAt(Math.min(placed.pos, editor.state.doc.length))
        editor.dispatch({
          changes: placed.before
            ? { from: line.from, insert: `${insert}\n` }
            : { from: line.to, insert: `\n${insert}` },
          effects: dropSuggestion.of(id),
          userEvent: 'input',
        })
      },
      placeDirective(range, directive) {
        const editor = current()
        if (!editor) return
        const text = editor.state.doc.toString()
        const typed = text.slice(range.from, range.to)
        const at =
          typed === '@' || range.from === range.to ? range : { from: range.from, to: range.from }
        const change = placeDirective(text, at.from, at.to, directive)
        editor.dispatch({
          changes: { from: change.from, to: change.to, insert: change.insert },
          selection: EditorSelection.cursor(change.cursor),
          scrollIntoView: true,
          userEvent: 'input',
        })
        editor.focus()
      },
      removeDirective(card) {
        const editor = current()
        const pos = posOf(card)
        if (editor && pos !== undefined) removeDirectiveAt(editor, pos)
      },
      lineOf(card) {
        const editor = current()
        const pos = posOf(card)
        if (!editor || pos === undefined) return undefined
        const line = editor.state.doc.lineAt(pos)
        return editor.state.field(directivesField).find((range) => range.from === line.from)?.line
      },
      setProblems(lines) {
        current()?.dispatch({ effects: setProblemLines.of([...lines]) })
      },
      goToLine(line) {
        const editor = current()
        if (!editor) return
        const target = editor.state.doc.line(Math.min(Math.max(line, 1), editor.state.doc.lines))
        editor.dispatch({
          selection: EditorSelection.cursor(target.from),
          effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
        })
        editor.focus()
      },
      scrollToSuggestion(id) {
        const editor = current()
        if (!editor) return
        const placed = editor.state
          .field(suggestionsField)
          .filter((item) => id === undefined || item.id === id)
          .toSorted((a, b) => a.pos - b.pos)[0]
        if (!placed) return
        editor.dispatch({
          effects: EditorView.scrollIntoView(Math.min(placed.pos, editor.state.doc.length), {
            y: 'center',
          }),
        })
      },
      cursor() {
        const head = current()?.state.selection.main.head ?? 0
        return { from: head, to: head }
      },
      coordsAt(pos) {
        const editor = current()
        const outer = box.current?.getBoundingClientRect()
        const coords = editor?.coordsAtPos(pos)
        if (!coords || !outer) return undefined
        return { top: coords.bottom - outer.top, left: coords.left - outer.left }
      },
      focus() {
        current()?.focus()
      },
    }
  }, [])

  return (
    <>
      <div ref={box} className="min-h-80" />
      {mounted.map((host) =>
        createPortal(renderHost(host.spec, host.element), host.element, String(host.key)),
      )}
    </>
  )
}
