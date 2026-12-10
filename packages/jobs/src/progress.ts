import type { JobProgress } from '@holtkeeper/store'

/** Reports a running job's progress without writing on every call. */
export interface ProgressReporter {
  report(progress: Omit<JobProgress, 'updatedAt'>): void
  /** Drops anything not written yet; later reports are ignored. */
  stop(): void
}

const runningStep = (progress: Omit<JobProgress, 'updatedAt'>) =>
  progress.steps.find((step) => step.status === 'running')?.id

/**
 * Keeps the latest report and writes it at most once per `intervalMs`, right away when the running
 * step changes. Write errors are ignored.
 */
export function createProgressReporter(options: {
  write: (progress: JobProgress) => Promise<unknown>
  now: () => Date
  intervalMs: number
}): ProgressReporter {
  const { write, now, intervalMs } = options
  let latest: Omit<JobProgress, 'updatedAt'> | undefined
  let running: string | undefined
  let started = false
  let writtenAt = Number.NEGATIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (stopped || !latest) return
    const next = latest
    latest = undefined
    writtenAt = now().getTime()
    void write({ ...next, updatedAt: now().toISOString() }).catch(() => {})
  }

  return {
    report(progress) {
      if (stopped) return
      latest = progress
      const step = runningStep(progress)
      const changed = !started || step !== running
      started = true
      running = step
      const wait = writtenAt + intervalMs - now().getTime()
      if (changed || wait <= 0) flush()
      else timer ??= setTimeout(flush, wait)
    },
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = undefined
    },
  }
}
