import { describe, expect, test } from 'bun:test'

import { APPROVAL_MARKER, releaseStatusNote } from './approval-note.ts'
import { englishReviewMessages } from './messages.ts'

describe('releaseStatusNote', () => {
  test('renders waiting status with pending pipeline and ticked checks', () => {
    const body = releaseStatusNote({
      state: 'waiting',
      rule: 'Release MRs',
      virtual: true,
      fileUrl: 'https://hk.example/repos/work/shapes/circle?tab=auto-approve',
      checks: [
        { id: 'release', source: 'development', target: 'main', status: 'ok' },
        { id: 'pipeline', status: 'pending' },
        { id: 'hours', status: 'pending', hours: 'weekdays 09:00-17:00 UTC' },
      ],
      buttons: [
        {
          label: 'Edit approval rules',
          href: 'https://hk.example/repos/work/shapes/circle?tab=auto-approve',
        },
      ],
      messages: englishReviewMessages,
    })
    expect(body).toStartWith(APPROVAL_MARKER)
    expect(body).toContain('🕓 **Auto-approve is waiting**')
    expect(body).toContain('`APPROVALS.md`')
    expect(body).toContain('(virtual)')
    expect(body).toContain('✓ Release MR: `development` → `main`')
    expect(body).toContain('⏳ Pipeline has not finished yet')
    expect(body).toContain('⏳ Outside working hours (weekdays 09:00-17:00 UTC)')
    expect(body).toContain(
      'Holtkeeper checks again when the pipeline finishes or new commits arrive.',
    )
    expect(body).toContain('[Edit approval rules]')
  })

  test('renders blocked status with failed checks and guards', () => {
    const body = releaseStatusNote({
      state: 'blocked',
      rule: 'Release MRs',
      virtual: false,
      checks: [
        { id: 'release', source: 'develop', target: 'main', status: 'ok' },
        { id: 'pipeline', status: 'failed' },
        { id: 'reviewed', status: 'failed', reviewed: 1, count: 3, findings: 0 },
        { id: 'findings', status: 'failed', count: 2 },
        { id: 'vulnerabilities', status: 'failed' },
        { id: 'paths', status: 'failed', paths: ['.gitlab-ci.yml'] },
        { id: 'guard', status: 'failed', guard: 'approvals-file' },
        { id: 'unchecked', status: 'failed', parts: ['findings'] },
      ],
      buttons: [],
      messages: englishReviewMessages,
    })
    expect(body).toContain('⛔ **Not approved automatically**')
    expect(body).toContain('✗ Pipeline did not pass')
    expect(body).toContain('✗ 1 of 3 MRs inside were reviewed')
    expect(body).toContain('✗ 2 open findings in the MRs inside')
    expect(body).toContain('✗ Critical vulnerabilities unknown: no audit yet')
    expect(body).toContain('✗ Touches blocked paths: `.gitlab-ci.yml`')
    expect(body).toContain('✗ Changes APPROVALS.md; never approved automatically')
    expect(body).toContain('✗ Could not check in full: findings')
  })
})
