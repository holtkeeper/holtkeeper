import { describe, expect, test } from 'bun:test'

import { featureOf, featureTaskKinds, filterableFeatures } from './features.ts'

describe('featureOf', () => {
  test('maps task kinds to features and the rest to other', () => {
    expect(featureOf('review')).toBe('reviews')
    expect(featureOf('triage')).toBe('reviews')
    expect(featureOf('write-task')).toBe('other')
    expect(featureOf('ask')).toBe('ask')
    expect(featureOf('review-rules-draft')).toBe('knowledge')
    expect(featureOf('rule-miner')).toBe('knowledge')
    expect(featureOf('guide')).toBe('knowledge')
    expect(featureOf('knowledge-bootstrap')).toBe('knowledge')
    expect(featureOf('learning')).toBe('knowledge')
    expect(featureOf('library-digest')).toBe('libraries')
    expect(featureOf('release-notes')).toBe('releases')
    expect(featureOf('release-compare-parse')).toBe('releases')
    expect(featureOf('upgrade-check')).toBe('releases')
    expect(featureOf('upgrade-plan')).toBe('releases')
    expect(featureOf('slack-ops')).toBe('slack-ops')
    expect(featureOf('chat')).toBe('slack-ops')
    expect(featureOf('chat-summary')).toBe('slack-ops')
    expect(featureOf('security-triage')).toBe('security')
    expect(featureOf('vision-describe')).toBe('vision')
    expect(featureOf('vision-jira')).toBe('vision')
    expect(featureOf('vision-figma')).toBe('vision')
    expect(featureOf('vision-confluence')).toBe('vision')
    expect(featureOf('embedding')).toBe('indexing')
    expect(featureOf('atlassian-embedding')).toBe('indexing')
    expect(featureOf('widget-digest')).toBe('other')
    expect(featureOf('')).toBe('other')
  })

  test('every listed kind maps back to its feature, and no kind is listed twice', () => {
    const kinds = filterableFeatures.flatMap((feature) => featureTaskKinds[feature])
    expect(new Set(kinds).size).toBe(kinds.length)
    for (const feature of filterableFeatures)
      for (const kind of featureTaskKinds[feature]) expect(featureOf(kind)).toBe(feature)
  })
})
