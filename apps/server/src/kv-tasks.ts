import type { KvStore } from '@holtkeeper/store'
import { z } from 'zod'

/** How long a running marker counts after its last heartbeat before its run is taken for dead. */
const TASK_RUNNING_SECONDS = 15 * 60
/** How often a run renews its marker. */
const TASK_BEAT_SECONDS = 5 * 60
/** How long a failure is shown before the task reads as never run. */
const TASK_FAILED_SECONDS = 10 * 60

/** Where a background task stands; `done` carries the run's result. */
type KvTaskState<T extends object> =
  | { status: 'none' }
  | { status: 'running'; startedAt: string }
  | { status: 'failed'; error: string }
  | ({ status: 'done' } & T)

/** What a run hands back: its result and how long to keep it. */
interface KvTaskResult<T extends object> {
  result: T
  keepSeconds: number
}

/** Background runs tracked in a `KvStore`, one task per key. */
export interface KvTasks<T extends object> {
  /**
   * Where the task of `key` stands; a running marker not renewed for 15 minutes reads as `none`.
   */
  read(key: string): Promise<KvTaskState<T>>
  /**
   * Starts `run` in the background unless the task of `key` is running or done, whose state is
   * answered instead. Within one process a start always joins a run in flight; across processes
   * sharing the store only one start wins when the store has `compareAndSet`. A run renews its
   * marker while it lasts and writes its outcome only while the marker is still its own. The
   * result is kept for its `keepSeconds`, a failed run for ten minutes; when only storing the
   * result fails, the marker is dropped instead of recording a failure.
   */
  start(key: string, run: () => Promise<KvTaskResult<T>>): Promise<KvTaskState<T>>
}

interface InFlight<T extends object> {
  startedAt: string
  beatAt: string
  outcome: Promise<KvTaskState<T>>
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const runningSchema = z.object({
  status: z.literal('running'),
  startedAt: z.string(),
  beatAt: z.string().optional(),
  runId: z.string(),
})
const failedSchema = z.object({ status: z.literal('failed'), error: z.string() })

/**
 * `KvTasks` over `kv`, with `schema` checking stored results, `now` as the clock and
 * `onBackground` receiving each run. A stored result `schema` rejects reads as `none`.
 */
export function kvTasks<T extends object>(deps: {
  kv: Pick<KvStore, 'get' | 'set'> & Partial<Pick<KvStore, 'compareAndSet' | 'delete'>>
  schema: z.ZodType<T>
  now: () => Date
  onBackground?: (work: Promise<unknown>) => void
}): KvTasks<T> {
  const { kv, now, schema } = deps
  const inFlight = new Map<string, InFlight<T>>()
  const alive = (entry: InFlight<T> | undefined): entry is InFlight<T> =>
    entry !== undefined && now().getTime() - Date.parse(entry.beatAt) <= TASK_RUNNING_SECONDS * 1000

  const stateOf = (raw: unknown): KvTaskState<T> => {
    const running = runningSchema.safeParse(raw).data
    if (running) {
      const age = now().getTime() - Date.parse(running.beatAt ?? running.startedAt)
      return age > TASK_RUNNING_SECONDS * 1000
        ? { status: 'none' }
        : { status: 'running', startedAt: running.startedAt }
    }
    const failed = failedSchema.safeParse(raw).data
    if (failed) return { status: 'failed', error: failed.error }
    if (typeof raw !== 'object' || raw === null || !('status' in raw) || raw.status !== 'done')
      return { status: 'none' }
    const { status: _, ...rest } = raw
    const done = schema.safeParse(rest)
    return done.success ? { status: 'done', ...done.data } : { status: 'none' }
  }

  const read = async (key: string): Promise<KvTaskState<T>> => {
    const local = inFlight.get(key)
    if (alive(local)) return { status: 'running', startedAt: local.startedAt }
    return stateOf(await kv.get(key).catch(() => undefined))
  }

  const execute = (
    key: string,
    marker: object,
    run: () => Promise<KvTaskResult<T>>,
    onBeat: (at: string) => void,
  ) => {
    let current: object = marker
    const replace = async (value: object, ttlSeconds: number) => {
      if (kv.compareAndSet) return kv.compareAndSet(key, current, value, ttlSeconds)
      await kv.set(key, value, ttlSeconds)
      return true
    }
    let beating = Promise.resolve()
    const beat = async () => {
      const beatAt = now().toISOString()
      const next = { ...current, beatAt }
      if (await replace(next, TASK_RUNNING_SECONDS).catch(() => false)) {
        current = next
        onBeat(beatAt)
      }
    }
    const timer = setInterval(() => {
      beating = beating.then(beat)
    }, TASK_BEAT_SECONDS * 1000)
    timer.unref?.()
    return (async (): Promise<KvTaskState<T>> => {
      let result: KvTaskResult<T>
      try {
        result = await run()
      } catch (error) {
        clearInterval(timer)
        await beating
        const failed = { status: 'failed' as const, error: messageOf(error) }
        await replace(failed, TASK_FAILED_SECONDS).catch(() => false)
        return failed
      }
      clearInterval(timer)
      await beating
      const done: KvTaskState<T> = { status: 'done', ...result.result }
      const persist = async (attempts: number): Promise<boolean> => {
        try {
          await replace(done, result.keepSeconds)
          return true
        } catch {
          return attempts > 1 ? persist(attempts - 1) : false
        }
      }
      if (!(await persist(2))) await kv.delete?.(key).catch(() => {})
      return done
    })()
  }

  const start = async (
    key: string,
    run: () => Promise<KvTaskResult<T>>,
  ): Promise<KvTaskState<T>> => {
    const local = inFlight.get(key)
    if (alive(local)) return { status: 'running', startedAt: local.startedAt }
    const raw = await kv.get(key).catch(() => undefined)
    const current = stateOf(raw)
    if (current.status === 'running' || current.status === 'done') return current
    if (alive(inFlight.get(key))) return read(key)
    const startedAt = now().toISOString()
    const marker = { status: 'running', startedAt, runId: crypto.randomUUID() }
    const claim = (async () => {
      if (kv.compareAndSet) return kv.compareAndSet(key, raw, marker, TASK_RUNNING_SECONDS)
      await kv.set(key, marker, TASK_RUNNING_SECONDS)
      return true
    })()
    const stored = async () => stateOf(await kv.get(key).catch(() => undefined))
    const entry: InFlight<T> = {
      startedAt,
      beatAt: startedAt,
      outcome: claim
        .then(
          (won) =>
            won
              ? execute(key, marker, run, (at) => {
                  entry.beatAt = at
                })
              : stored(),
          (error: unknown): KvTaskState<T> => ({
            status: 'failed',
            error: messageOf(error),
          }),
        )
        .finally(() => {
          if (inFlight.get(key) === entry) inFlight.delete(key)
        }),
    }
    inFlight.set(key, entry)
    const forget = () => {
      if (inFlight.get(key) === entry) inFlight.delete(key)
    }
    const won = await claim.catch((error: unknown) => {
      forget()
      throw error
    })
    if (!won) {
      forget()
      return stored()
    }
    deps.onBackground?.(entry.outcome)
    return { status: 'running', startedAt }
  }

  return { read, start }
}
