import { describe, expect, test } from 'bun:test'

import { EditorState } from '@codemirror/state'

import { directivesField, dropSuggestion, setSuggestions, suggestionsField } from './extensions.ts'

const stateOf = (doc: string) =>
  EditorState.create({ doc, extensions: [directivesField, suggestionsField] })

const anchored = (state: EditorState) =>
  state.update({ effects: setSuggestions.of([{ id: 's1', pos: 18 }]) }).state

describe('suggestion positions', () => {
  const doc = '# Widgets\n- Round.\n# Colors\n- Red.\n'

  test('stay on their anchor line when text is typed at its end or above', () => {
    let state = anchored(stateOf(doc))
    state = state.update({ changes: { from: 18, insert: ' Always' } }).state
    expect(state.doc.lineAt(state.field(suggestionsField)[0]?.pos ?? 0).text).toBe(
      '- Round. Always',
    )
    state = state.update({ changes: { from: 0, insert: 'Intro\n' } }).state
    expect(state.doc.lineAt(state.field(suggestionsField)[0]?.pos ?? 0).text).toBe(
      '- Round. Always',
    )
    const end = state.doc.lineAt(state.field(suggestionsField)[0]?.pos ?? 0).to
    state = state.update({ changes: { from: end, insert: '\n' } }).state
    expect(state.doc.lineAt(state.field(suggestionsField)[0]?.pos ?? 0).text).toBe(
      '- Round. Always',
    )
  })

  test('follow deletions of the lines above', () => {
    let state = anchored(stateOf(doc))
    state = state.update({ changes: { from: 0, to: 10 } }).state
    expect(state.doc.lineAt(state.field(suggestionsField)[0]?.pos ?? 0).text).toBe('- Round.')
  })

  test('accepted or rejected suggestions leave', () => {
    const state = anchored(stateOf(doc)).update({ effects: dropSuggestion.of('s1') }).state
    expect(state.field(suggestionsField)).toEqual([])
  })
})

test('directive lines follow every change', () => {
  let state = stateOf('# Widgets\n')
  expect(state.field(directivesField)).toEqual([])
  state = state.update({ changes: { from: 0, insert: '@@defaults\n' } }).state
  expect(state.field(directivesField).map((range) => [range.from, range.to, range.raw])).toEqual([
    [0, 10, '@@defaults'],
  ])
})
