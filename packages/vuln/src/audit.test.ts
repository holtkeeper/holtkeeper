import { describe, expect, test } from 'bun:test'

import { runAudit } from './audit.ts'
import { finding } from './test-helpers.ts'
import type { Scanner } from './types.ts'

const a = finding({ id: 'GHSA-a' })
const b = finding({ id: 'GHSA-b' })

const scanner = (findings: ReturnType<typeof finding>[]): Scanner => ({
  name: 'fake',
  scan: async () => findings,
})

describe('runAudit', () => {
  test('reports what the scanner found', async () => {
    const report = await runAudit({ dir: '/repo', scanner: scanner([a, b]) })
    expect(report).toEqual({ scanner: 'fake', findings: [a, b], ignored: [], expired: [] })
  })

  test('hides allowlisted findings', async () => {
    const report = await runAudit({
      dir: '/repo',
      scanner: scanner([a, b]),
      allowlist: [{ id: 'GHSA-a', reason: 'accepted' }],
    })
    expect(report.findings).toEqual([b])
    expect(report.ignored.map((ignored) => ignored.finding)).toEqual([a])
  })
})
