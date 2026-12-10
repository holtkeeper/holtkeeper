import { describe, expect, test } from 'bun:test'

import {
  APPROVAL_TEMPLATES,
  DEFAULT_BLOCKED_PATHS,
  addTemplate,
  approvalRules,
  defaultApprovalsConfig,
  parseApprovalsMd,
  parseHours,
  renderApprovalsMd,
} from './approvals-md.ts'

describe('parseApprovalsMd', () => {
  test('an empty or plain file keeps the defaults and reads the body as rules', () => {
    expect(parseApprovalsMd('')).toEqual(defaultApprovalsConfig())
    const plain = parseApprovalsMd('## Docs only\nApprove docs.')
    expect(plain.rules.text).toBe('## Docs only\nApprove docs.')
    expect(plain.blocked).toEqual([...DEFAULT_BLOCKED_PATHS])
  })

  test('reads switches, conditions, hours and blocked paths', () => {
    const config = parseApprovalsMd(
      [
        '---',
        'release: true',
        'release-conditions: [pipeline, paths, nonsense]',
        'release-hours: weekdays 9:00-17:30',
        'timezone: Europe/Berlin',
        'rules: true',
        'blocked:',
        '  - "**/CODEOWNERS"',
        '  - deploy/**',
        '---',
        '## Never',
        'Do not approve widget migrations.',
      ].join('\n'),
    )
    expect(config).toEqual({
      release: {
        enabled: true,
        conditions: ['pipeline', 'paths'],
        hours: { days: 'weekdays', from: '09:00', to: '17:30', timeZone: 'Europe/Berlin' },
      },
      rules: { enabled: true, text: '## Never\nDo not approve widget migrations.' },
      blocked: ['**/CODEOWNERS', 'deploy/**'],
    })
  })

  test('an empty blocked list blocks nothing', () => {
    expect(parseApprovalsMd('---\nblocked: []\n---\n').blocked).toEqual([])
    expect(parseApprovalsMd('---\nblocked:\n---\n').blocked).toEqual([])
  })

  test('render and parse round-trip', () => {
    const config = {
      release: {
        enabled: true,
        conditions: ['pipeline' as const, 'reviewed' as const],
        hours: { days: 'all' as const, from: '08:00', to: '20:00', timeZone: 'UTC' },
      },
      rules: { enabled: false, text: '## Docs only\nApprove docs.' },
      blocked: ['**/*.env*', '.gitlab-ci.yml'],
    }
    expect(parseApprovalsMd(renderApprovalsMd(config))).toEqual(config)
    const none = { ...defaultApprovalsConfig(), blocked: [] }
    expect(parseApprovalsMd(renderApprovalsMd(none))).toEqual(none)
  })
})

test('parseHours accepts weekdays and every day windows only', () => {
  expect(parseHours('every day 22:00-06:00')).toEqual({
    days: 'all',
    from: '22:00',
    to: '06:00',
    timeZone: 'UTC',
  })
  expect(parseHours('mornings')).toBeUndefined()
})

test('approvalRules splits sections and marks never rules', () => {
  const rules = approvalRules(
    [
      '# Auto-approve',
      'intro',
      '## Small changes',
      'At most 2 files.',
      '```',
      '## not a heading',
      '```',
      '## Empty',
      '## Never',
      'No payments.',
    ].join('\n'),
  )
  expect(rules.map((rule) => [rule.heading, rule.never])).toEqual([
    ['Small changes', false],
    ['Never', true],
  ])
  expect(rules[0]?.text).toContain('## not a heading')
})

test('addTemplate appends once', () => {
  const docs = APPROVAL_TEMPLATES.find((template) => template.id === 'docs')!
  const once = addTemplate('## Never\nNo payments.', docs)
  expect(once).toContain('## Docs only')
  expect(addTemplate(once, docs)).toBe(once)
  expect(addTemplate('', docs)).toBe(`${docs.text}\n`)
})
