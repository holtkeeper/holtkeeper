import { describe, expect, test } from 'bun:test'

import { toSlackMrkdwn } from './mrkdwn.ts'

describe('toSlackMrkdwn', () => {
  test('converts Markdown pipe tables into Slack bullet points', () => {
    const input = [
      'Found three matching repositories:',
      '',
      '| Repository | Commits `dev` -> `main` | Jira tasks | Version |',
      '|---|---|---|---|',
      '| `wnf3/baccarat/dealer-frontend` | 0 | none | `1.23.0` |',
      '| `wnf3/baccarat/game-frontend` | 2 | ABC-1 | `3.53.0` |',
    ].join('\n')

    const result = toSlackMrkdwn(input)
    expect(result).not.toContain('|---|')
    expect(result).toContain(
      '• `wnf3/baccarat/dealer-frontend` — Commits `dev` -> `main`: 0 · Jira tasks: none · Version: `1.23.0`',
    )
    expect(result).toContain(
      '• `wnf3/baccarat/game-frontend` — Commits `dev` -> `main`: 2 · Jira tasks: ABC-1 · Version: `3.53.0`',
    )
  })

  test('converts bold, headings and links to Slack mrkdwn', () => {
    const input = [
      '### Next steps',
      '**Confirm** [MR !42](https://git.example.com/mr/42) or __cancel__ it.',
    ].join('\n')

    expect(toSlackMrkdwn(input)).toBe(
      '*Next steps*\n*Confirm* <https://git.example.com/mr/42|MR !42> or *cancel* it.',
    )
  })

  test('preserves inline code and fenced blocks untouched', () => {
    const input = [
      'Use `a ** b` and keep this block:',
      '```',
      '| col | val |',
      '|---|---|',
      '| **raw** | 1 |',
      '```',
    ].join('\n')

    const result = toSlackMrkdwn(input)
    expect(result).toContain('`a ** b`')
    expect(result).toContain('| col | val |\n|---|---|\n| **raw** | 1 |')
  })
})
