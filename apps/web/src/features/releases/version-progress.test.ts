import { describe, expect, test } from 'bun:test'

import { deployProgress } from './version-progress.ts'

describe('deployProgress', () => {
  test('is undefined without environments', () => {
    expect(deployProgress([])).toBeUndefined()
  })

  test('counts the environments that run it and keeps the others neutral', () => {
    const progress = deployProgress([
      { tone: 'success', label: 'staging: live' },
      { tone: 'skipped', label: 'production: not live' },
    ])
    expect(progress?.label).toBe('Live on 1 of 2 environments')
    expect(progress?.segments.map((segment) => segment.tone)).toEqual(['success', 'default'])
  })

  test('uses the singular for one environment', () => {
    expect(deployProgress([{ tone: 'skipped', label: 'production: not live' }])?.label).toBe(
      'Live on 0 of 1 environment',
    )
  })
})
