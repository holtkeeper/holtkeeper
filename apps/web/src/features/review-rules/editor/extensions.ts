import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import {
  EditorState,
  type Extension,
  type Line,
  type Range,
  StateEffect,
  StateField,
} from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  keymap,
} from '@codemirror/view'

import { type DirectiveRange, directiveRanges, opensPicker } from './page-lines.ts'
import type { HostSpec, WidgetHosts } from './widget-hosts.ts'

/** What the editor tells the page around it. */
export interface RulesEditorCallbacks {
  onChange: (text: string) => void
  /** A typed `@` (at `from`, one character) asks for the include picker. */
  onPick: (range: { from: number; to: number }) => void
  /** Enter at the start of a card's line. */
  onActivate: (raw: string) => void
  onSave: () => void
}

/** The include and block lines of the document, kept in step with every change. */
export const directivesField = StateField.define<DirectiveRange[]>({
  create: (state) => directiveRanges(state.doc.toString()),
  update: (ranges, tr) => (tr.docChanged ? directiveRanges(tr.state.doc.toString()) : ranges),
})

/** A suggestion card placed after the line holding `pos`, or before it with `before`. */
export interface PlacedSuggestion {
  id: string
  pos: number
  before?: boolean
}

/** Replaces every suggestion card. */
export const setSuggestions = StateEffect.define<PlacedSuggestion[]>()
/** Removes one suggestion card (accepted or rejected). */
export const dropSuggestion = StateEffect.define<string>()

/**
 * Suggestion cards and where they sit; positions follow edits and stay on their anchor line when
 * text is typed at its end.
 */
export const suggestionsField = StateField.define<PlacedSuggestion[]>({
  create: () => [],
  update(value, tr) {
    let next = tr.docChanged
      ? value.map((item) => ({ ...item, pos: tr.changes.mapPos(item.pos, -1) }))
      : value
    for (const effect of tr.effects) {
      if (effect.is(setSuggestions)) next = effect.value
      if (effect.is(dropSuggestion)) next = next.filter((item) => item.id !== effect.value)
    }
    return next
  },
})

/** Marks lines a save refused (1-based); any edit clears them. */
export const setProblemLines = StateEffect.define<number[]>()

const problemsField = StateField.define<number[]>({
  create: () => [],
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setProblemLines)) return effect.value
    return tr.docChanged ? [] : value
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) =>
      Decoration.set(
        state
          .field(field)
          .filter((line) => line >= 1 && line <= state.doc.lines)
          .map((line) =>
            Decoration.line({ class: 'cm-rules-problem' }).range(state.doc.line(line).from),
          ),
        true,
      ),
    ),
})

const sameSpec = (a: HostSpec, b: HostSpec) =>
  a.kind === 'directive'
    ? b.kind === 'directive' && a.raw === b.raw
    : b.kind === 'suggestion' && a.id === b.id

class HostWidget extends WidgetType {
  readonly spec: HostSpec
  readonly hosts: WidgetHosts

  constructor(spec: HostSpec, hosts: WidgetHosts) {
    super()
    this.spec = spec
    this.hosts = hosts
  }

  override eq(other: HostWidget) {
    return sameSpec(this.spec, other.spec)
  }

  toDOM() {
    const element = document.createElement('div')
    element.className = this.spec.kind === 'directive' ? 'cm-rules-card' : 'cm-rules-suggestion'
    this.hosts.add(element, this.spec)
    return element
  }

  override destroy(element: HTMLElement) {
    this.hosts.remove(element)
  }

  override get estimatedHeight() {
    return this.spec.kind === 'directive' ? 56 : 132
  }
}

function cards(hosts: WidgetHosts): Extension {
  const directiveDecorations = StateField.define<DecorationSet>({
    create: (state) => build(state.field(directivesField)),
    update: (value, tr) => (tr.docChanged ? build(tr.state.field(directivesField)) : value),
    provide: (field) => [
      EditorView.decorations.from(field),
      EditorView.atomicRanges.of((view) => view.state.field(field)),
    ],
  })
  function build(ranges: readonly DirectiveRange[]): DecorationSet {
    return Decoration.set(
      ranges.map((range) =>
        Decoration.replace({
          widget: new HostWidget({ kind: 'directive', raw: range.raw }, hosts),
          block: true,
        }).range(range.from, range.to),
      ),
    )
  }
  const suggestionDecorations = EditorView.decorations.compute([suggestionsField], (state) =>
    Decoration.set(
      state.field(suggestionsField).map((item) => {
        const line = state.doc.lineAt(Math.min(item.pos, state.doc.length))
        return Decoration.widget({
          widget: new HostWidget({ kind: 'suggestion', id: item.id }, hosts),
          block: true,
          side: item.before ? -1 : 1,
        }).range(item.before ? line.from : line.to)
      }),
      true,
    ),
  )
  return [directiveDecorations, suggestionDecorations]
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const HEADING = /^(#{1,6})\s/
const BULLET = /^(\s*)([-*+]|\d+[.)])\s/
const CODE_SPAN = /`[^`\n]+`/g

function markdownDecorations(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const { doc } = view.state
  let fence: string | undefined
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number)
    const marker = FENCE.exec(line.text)?.[1]
    if (fence || marker) {
      ranges.push(Decoration.line({ class: 'cm-md-code' }).range(line.from))
      if (fence && marker && marker[0] === fence[0] && marker.length >= fence.length)
        fence = undefined
      else if (!fence && marker) fence = marker
      continue
    }
    const heading = HEADING.exec(line.text)
    if (heading?.[1]) {
      ranges.push(
        Decoration.line({ class: `cm-md-h${Math.min(heading[1].length, 3)}` }).range(line.from),
        Decoration.mark({ class: 'cm-md-mark' }).range(line.from, line.from + heading[1].length),
      )
    }
    const bullet = BULLET.exec(line.text)
    if (bullet?.[2]) {
      const start = line.from + (bullet[1]?.length ?? 0)
      ranges.push(Decoration.mark({ class: 'cm-md-bullet' }).range(start, start + bullet[2].length))
    }
    if (line.text.startsWith('>'))
      ranges.push(Decoration.line({ class: 'cm-md-quote' }).range(line.from))
    for (const match of line.text.matchAll(CODE_SPAN))
      ranges.push(
        Decoration.mark({ class: 'cm-md-code-span' }).range(
          line.from + match.index,
          line.from + match.index + match[0].length,
        ),
      )
  }
  return Decoration.set(ranges, true)
}

const markdown = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = markdownDecorations(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = markdownDecorations(update.view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

const directiveOn = (state: EditorState, line: Line) =>
  state.field(directivesField).find((range) => range.from === line.from)

function removeLine(view: EditorView, line: Line) {
  const { doc } = view.state
  const change =
    line.number < doc.lines
      ? { from: line.from, to: line.to + 1 }
      : line.number > 1
        ? { from: line.from - 1, to: line.to }
        : { from: line.from, to: line.to }
  view.dispatch({ changes: change, userEvent: 'delete' })
}

/** Removes the include or block line starting at `pos`, as a card's Remove button does. */
export function removeDirectiveAt(view: EditorView, pos: number) {
  removeLine(view, view.state.doc.lineAt(pos))
}

function cardKeys(callbacks: { current: RulesEditorCallbacks }): Extension {
  return keymap.of([
    {
      key: 'Backspace',
      run: (view) => {
        const { state } = view
        const selection = state.selection.main
        if (!selection.empty || state.readOnly) return false
        const line = state.doc.lineAt(selection.head)
        if (directiveOn(state, line)) {
          removeLine(view, line)
          return true
        }
        if (selection.head !== line.from || line.number === 1) return false
        const previous = state.doc.line(line.number - 1)
        if (!directiveOn(state, previous)) return false
        view.dispatch({ changes: { from: previous.from, to: line.from }, userEvent: 'delete' })
        return true
      },
    },
    {
      key: 'Delete',
      run: (view) => {
        const { state } = view
        const selection = state.selection.main
        if (!selection.empty || state.readOnly) return false
        const line = state.doc.lineAt(selection.head)
        if (directiveOn(state, line)) {
          removeLine(view, line)
          return true
        }
        if (selection.head !== line.to || line.number === state.doc.lines) return false
        const next = state.doc.line(line.number + 1)
        if (!directiveOn(state, next)) return false
        view.dispatch({ changes: { from: line.to, to: next.to }, userEvent: 'delete' })
        return true
      },
    },
    {
      key: 'Enter',
      run: (view) => {
        const { state } = view
        const selection = state.selection.main
        if (!selection.empty) return false
        const line = state.doc.lineAt(selection.head)
        const directive = directiveOn(state, line)
        if (!directive || selection.head !== line.from) return false
        callbacks.current.onActivate(directive.raw)
        return true
      },
    },
    {
      key: 'Mod-s',
      preventDefault: true,
      run: () => {
        callbacks.current.onSave()
        return true
      },
    },
  ])
}

const theme = EditorView.theme({
  '&': { color: 'var(--fg)', backgroundColor: 'transparent', fontSize: '13.5px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-sans)', lineHeight: '1.65' },
  '.cm-content': { minHeight: '20rem', padding: '14px 0 18px', caretColor: 'var(--brand)' },
  '.cm-line': { padding: '0 18px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--fg)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
    { backgroundColor: 'color-mix(in oklab, var(--brand) 22%, transparent)' },
  '.cm-md-h1': { fontSize: '1.3em', fontWeight: '600', paddingTop: '6px' },
  '.cm-md-h2': { fontSize: '1.15em', fontWeight: '600', paddingTop: '4px' },
  '.cm-md-h3': { fontSize: '1.02em', fontWeight: '600', paddingTop: '2px' },
  '.cm-md-mark, .cm-md-bullet': { color: 'var(--dim)' },
  '.cm-md-quote': { color: 'var(--fg-muted)' },
  '.cm-md-code': {
    fontFamily: 'var(--font-mono)',
    fontSize: '12.5px',
    backgroundColor: 'var(--sunk)',
  },
  '.cm-md-code-span': {
    fontFamily: 'var(--font-mono)',
    fontSize: '0.92em',
    backgroundColor: 'var(--chip)',
    borderRadius: '4px',
    padding: '1px 4px',
  },
  '.cm-rules-problem': {
    backgroundColor: 'color-mix(in oklab, var(--bad) 10%, transparent)',
    boxShadow: 'inset 2px 0 var(--bad)',
  },
  '.cm-rules-card, .cm-rules-suggestion': { padding: '4px 18px' },
})

/**
 * Everything the rules editor adds to a plain CodeMirror: include and block lines drawn as cards
 * (atomic, removed whole by Backspace and Delete, opened by Enter at their start), suggestion
 * cards, refused-line marks, light Markdown styling, the `@` trigger of the include picker, Mod-S
 * and undo history. Tab is left to the browser so keyboard users can leave the editor.
 */
export function rulesExtensions(options: {
  hosts: WidgetHosts
  callbacks: { current: RulesEditorCallbacks }
  readOnly: boolean
  label: string
  describedBy: string
}): Extension {
  const { hosts, callbacks } = options
  return [
    history(),
    directivesField,
    suggestionsField,
    problemsField,
    cards(hosts),
    markdown,
    cardKeys(callbacks),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorState.readOnly.of(options.readOnly),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      'aria-label': options.label,
      'aria-describedby': options.describedBy,
    }),
    EditorView.inputHandler.of((view, from, to, text) => {
      if (text !== '@' || view.state.readOnly) return false
      const line = view.state.doc.lineAt(from)
      if (!opensPicker(line.text.slice(0, from - line.from))) return false
      view.dispatch({
        changes: { from, to, insert: '@' },
        selection: { anchor: from + 1 },
        userEvent: 'input.type',
      })
      callbacks.current.onPick({ from, to: from + 1 })
      return true
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) callbacks.current.onChange(update.state.doc.toString())
    }),
    theme,
  ]
}
