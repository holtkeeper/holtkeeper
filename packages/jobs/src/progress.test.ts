import { describe, expect, test } from 'bun:test'

import type { JobProgress } from '@holtkeeper/store'

import { createProgressReporter } from './progress.ts'

const steps = (running: string) => ({
  steps: [
    { id: 'prepare', label: 'Prepare', status: running === 'prepare' ? 'running' : 'done' },
    { id: 'review', label: 'Review', status: running === 'review' ? 'running' : 'pending' },
  ] as JobProgress['steps'],
})

const setup = (intervalMs = 5000) => {
  let clock = Date.parse('2026-10-30T10:00:00.000Z')
  const writes: JobProgress[] = []
  let failing = false
  const reporter = createProgressReporter({
    write: async (progress) => {
      writes.push(progress)
      if (failing) throw new Error('store down')
    },
    now: () => new Date(clock),
    intervalMs,
  })
  return {
    reporter,
    writes,
    tick: (ms: number) => {
      clock += ms
    },
    fail: () => {
      failing = true
    },
  }
}

describe('createProgressReporter', () => {
  test('writes the first report and every change of the running step at once', () => {
    const { reporter, writes, tick } = setup()
    reporter.report(steps('prepare'))
    tick(100)
    reporter.report({ ...steps('review'), minutesLeft: 3 })
    expect(writes.map((w) => w.steps.find((s) => s.status === 'running')?.id)).toEqual([
      'prepare',
      'review',
    ])
    expect(writes[1]).toMatchObject({ minutesLeft: 3, updatedAt: '2026-10-30T10:00:00.100Z' })
    reporter.stop()
  })

  test('throttles reports within one step and writes the latest when the interval passed', async () => {
    const { reporter, writes, tick } = setup(30)
    reporter.report(steps('review'))
    reporter.report({ ...steps('review'), minutesLeft: 5 })
    reporter.report({ ...steps('review'), minutesLeft: 4 })
    expect(writes).toHaveLength(1)
    tick(30)
    await Bun.sleep(50)
    expect(writes.map((w) => w.minutesLeft)).toEqual([undefined, 4])
    tick(30)
    reporter.report({ ...steps('review'), minutesLeft: 2 })
    expect(writes.map((w) => w.minutesLeft)).toEqual([undefined, 4, 2])
    reporter.stop()
  })

  test('drops a pending report on stop and ignores later ones', async () => {
    const { reporter, writes } = setup(20)
    reporter.report(steps('review'))
    reporter.report({ ...steps('review'), minutesLeft: 1 })
    reporter.stop()
    reporter.report(steps('prepare'))
    await Bun.sleep(40)
    expect(writes).toHaveLength(1)
  })

  test('ignores write errors', () => {
    const { reporter, writes, fail } = setup()
    fail()
    expect(() => reporter.report(steps('prepare'))).not.toThrow()
    reporter.report(steps('review'))
    expect(writes).toHaveLength(2)
    reporter.stop()
  })
})
