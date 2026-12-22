import { describe, expect, test } from 'bun:test'

import { parseSseFrames, tokenizeSlackInline } from './simulate-stream.ts'

describe('slack simulate-stream helpers', () => {
  test('parses SSE frames across partial chunks', () => {
    const first = parseSseFrames(
      'event: progress\ndata: {"phase":"tool","label":"Checking"}\n\nevent: res',
    )
    expect(first.events).toEqual([
      { event: 'progress', data: '{"phase":"tool","label":"Checking"}' },
    ])
    expect(first.rest).toBe('event: res')

    const second = parseSseFrames(`${first.rest}ult\ndata: {"replyText":"ok","repos":[]}\n\n`)
    expect(second.events).toEqual([{ event: 'result', data: '{"replyText":"ok","repos":[]}' }])
    expect(second.rest).toBe('')
  })

  test('tokenizes Slack mrkdwn inline markup', () => {
    expect(
      tokenizeSlackInline('*Confirm* `wnf3/app` via <https://git.example.com/mr/4|MR !4> _now_'),
    ).toEqual([
      { kind: 'bold', text: 'Confirm' },
      { kind: 'text', text: ' ' },
      { kind: 'code', text: 'wnf3/app' },
      { kind: 'text', text: ' via ' },
      { kind: 'link', url: 'https://git.example.com/mr/4', label: 'MR !4' },
      { kind: 'text', text: ' ' },
      { kind: 'italic', text: 'now' },
    ])
  })
})
