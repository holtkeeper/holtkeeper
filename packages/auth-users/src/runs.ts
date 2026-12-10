import type { KvStore } from '@holtkeeper/store'

import type { SignInProgress, SignInRunFailure } from './views.ts'

/** One background sign-in as kept in the key-value store, so any process can report it. */
export interface SignInRun {
  provider: string
  username: string
  state: SignInProgress['state']
  step: SignInProgress['step']
  read: number
  total?: number
  tracked?: number
  failure?: SignInRunFailure
  userId?: string
  consumed?: boolean
  startedAt: string
  heartbeatAt: string
}

/** Where background sign-ins keep their status. */
export interface RunStore {
  get(id: string): Promise<SignInRun | undefined>
  set(id: string, run: SignInRun): Promise<void>
  /**
   * Marks a finished run as handed out, once: `true` for the single caller whose `run` was still
   * the stored record, `false` when it changed or another caller claimed it first.
   */
  claim(id: string, run: SignInRun): Promise<boolean>
}

/** Promises that run after a response went out; tests wait for them with `idle`. */
export interface Background {
  track(work: Promise<void>): void
  idle(): Promise<void>
}

/** How often a running sign-in writes its heartbeat. */
export const HEARTBEAT_MS = 5_000
/** A running sign-in whose heartbeat is older than this died with its process. */
const STALE_MS = 30_000
const RUN_TTL_SECONDS = 15 * 60

const runKey = (id: string) => `auth:signin:${id}`

const isRun = (value: unknown): value is SignInRun =>
  typeof value === 'object' &&
  value !== null &&
  'state' in value &&
  'startedAt' in value &&
  'heartbeatAt' in value

/** Runs in `kv` when there is one (shared by every process), else in this process. */
export function runStore(kv: Pick<KvStore, 'get' | 'set' | 'compareAndSet'> | undefined): RunStore {
  if (kv)
    return {
      get: async (id) => {
        const value = await kv.get(runKey(id))
        return isRun(value) ? value : undefined
      },
      set: (id, run) => kv.set(runKey(id), run, RUN_TTL_SECONDS),
      async claim(id, run) {
        if (run.consumed) return false
        const claimed = { ...run, consumed: true }
        if (kv.compareAndSet) return kv.compareAndSet(runKey(id), run, claimed, RUN_TTL_SECONDS)
        const current = await kv.get(runKey(id))
        if (!isRun(current) || current.consumed) return false
        await kv.set(runKey(id), claimed, RUN_TTL_SECONDS)
        return true
      },
    }
  const local = new Map<string, { run: SignInRun; until: number }>()
  return {
    async get(id) {
      const hit = local.get(id)
      if (!hit || hit.until < Date.now()) return undefined
      return hit.run
    },
    async set(id, run) {
      local.set(id, { run, until: Date.now() + RUN_TTL_SECONDS * 1000 })
    },
    async claim(id, run) {
      const hit = local.get(id)
      if (!hit || hit.until < Date.now() || hit.run !== run || run.consumed) return false
      hit.run = { ...run, consumed: true }
      return true
    },
  }
}

export function background(): Background {
  const running = new Set<Promise<void>>()
  return {
    track(work) {
      const settled = work
        .catch((error: unknown) => {
          console.warn(
            `sign-in: background work failed: ${error instanceof Error ? error.message : String(error)}`,
          )
        })
        .finally(() => running.delete(settled))
      running.add(settled)
    },
    async idle() {
      // oxlint-disable-next-line no-await-in-loop -- work may start more work while it settles
      while (running.size) await Promise.all(running)
    },
  }
}

/**
 * What the person waiting on the run sees: a running run past its deadline or without a recent
 * heartbeat has failed, whatever it last wrote.
 */
export function progressOf(
  run: SignInRun,
  now: Date,
  timeoutMs: number,
): Omit<SignInProgress, 'next'> {
  let { state, failure } = run
  if (state === 'running') {
    const at = now.getTime()
    if (at - Date.parse(run.startedAt) > timeoutMs + HEARTBEAT_MS) {
      state = 'failed'
      failure = 'timeout'
    } else if (at - Date.parse(run.heartbeatAt) > STALE_MS) {
      state = 'failed'
      failure = 'interrupted'
    }
  }
  return {
    state,
    provider: run.provider,
    username: run.username,
    step: run.step,
    read: run.read,
    ...(run.total !== undefined && { total: run.total }),
    ...(run.tracked !== undefined && { tracked: run.tracked }),
    ...(failure && { failure }),
  }
}

/**
 * Keeps one run's record current: `save` merges a patch and writes the newest record, at most
 * one write queued at a time, so bursts of progress collapse into few writes in order.
 */
export function runWriter(store: RunStore, id: string, first: SignInRun, now: () => Date) {
  let current = first
  let queued = false
  let chain: Promise<void> = Promise.resolve()
  const write = async () => {
    queued = false
    try {
      await store.set(id, current)
    } catch (error) {
      console.warn(
        `sign-in: could not save progress: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  const flush = () => {
    if (queued) return chain
    queued = true
    chain = chain.then(write)
    return chain
  }
  return {
    save(patch: Partial<SignInRun>) {
      current = { ...current, ...patch, heartbeatAt: now().toISOString() }
      return flush()
    },
    get current() {
      return current
    },
  }
}
