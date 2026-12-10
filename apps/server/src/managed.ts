import type { HoltkeeperConfig, HoltkeeperFileConfig } from '@holtkeeper/core'
import type { CredentialService, CredentialView } from '@holtkeeper/credentials'
import { type ForgeDefinition, commentsOffDefinition, readOnlyDefinition } from '@holtkeeper/forge'
import { type Limiter, resolveLimitPolicy } from '@holtkeeper/limits'
import {
  type ConfigSource,
  createConfigSource,
  gitlabForgeFactory,
} from '@holtkeeper/managed-config'
import type { SettingEntry, Store } from '@holtkeeper/store'
import type { Vault } from '@holtkeeper/vault'

import { globalLimits, limitedFetch } from './limits.ts'
import { type ReadOnlyRepos, readOnlyRepos } from './read-only.ts'
import { silentFor } from './review-mode.ts'

const GATE_CACHE_MS = 30_000

export interface ManagedConfigOptions {
  file: HoltkeeperFileConfig
  store: Store
  vault: Vault
  credentials: CredentialService
  limiter: Limiter
  /** How often tokens, limits and documents are re-read. Default one minute; 0 disables it. */
  pollMs?: number
  log?: (line: string) => void
}

/** A running config source plus what keeps it current. */
export interface ManagedConfig {
  source: ConfigSource
  /** The `repo.freeze` setting; every forge client of `source` already refuses writes it forbids. */
  readOnly: ReadOnlyRepos
  /** Re-reads limit settings and credentials, reconfigures the limiter, then rebuilds the config. */
  refresh(): Promise<void>
  stop(): void
}

/**
 * The server's `ConfigSource`: the file config plus the store's panel documents, panel GitLab
 * forges built with their credential's token and a `fetch` limited under the credential id. Every forge client refuses
 * changes to repositories `repo.freeze` keeps read-only (the most specific entry in force is a freeze, not a lift), and notes on merge
 * requests of silent repositories (`mergeRequests.review` mode `silent`), except on a merge request
 * someone asked the bot to review (its gate has a request; looked up at most every 30 seconds).
 */
export async function startManagedConfig(options: ManagedConfigOptions): Promise<ManagedConfig> {
  const { store, vault, credentials, limiter } = options
  let entries: SettingEntry[] = []
  let views = new Map<string, CredentialView>()

  const loadLimits = async () => {
    entries = await store.settings.list('limits.credentials')
    views = new Map((await credentials.list()).map((view) => [view.id, view]))
    const configured = globalLimits(entries)
    for (const view of views.values())
      limiter.configure(view.id, resolveLimitPolicy(view, configured))
  }
  await loadLimits()

  let current: (() => HoltkeeperConfig) | undefined
  const readOnly = readOnlyRepos(store, () => {
    if (!current) throw new Error('the config is not loaded yet')
    return current()
  })
  const requested = new Map<string, { at: number; value: Promise<boolean> }>()
  const wasRequested = (id: string, path: string, mergeRequest: number) => {
    const key = `${id}:${path}!${mergeRequest}`
    const at = Date.now()
    const cached = requested.get(key)
    if (cached && at - cached.at < GATE_CACHE_MS) return cached.value
    const value = store.reviewGates
      .get({ forge: id, path }, mergeRequest)
      .then((gate) => gate?.requestedAt !== undefined)
    requested.set(key, { at, value })
    if (requested.size > 1000)
      for (const [old, entry] of requested)
        if (at - entry.at >= GATE_CACHE_MS) requested.delete(old)
    return value
  }
  const silent = async (id: string, path: string, mergeRequest?: number) => {
    if ((await silentFor({ store }, { forge: id, path })) === undefined) return false
    return mergeRequest === undefined || !(await wasRequested(id, path, mergeRequest))
  }
  const guarded = (id: string, definition: ForgeDefinition) =>
    commentsOffDefinition(
      readOnlyDefinition(definition, (path) => readOnly({ forge: id, path })),
      (path, mergeRequest) => silent(id, path, mergeRequest),
    )
  const gitlab = gitlabForgeFactory({
    fetchFor: (doc) => {
      const id = doc.data.credentialId
      const view = views.get(id)
      return limitedFetch(limiter, view ?? { id, kind: doc.data.kind }, entries, (input, init) => {
        void credentials.markUsed(id)
        return fetch(input, init)
      })
    },
  })

  const source = await createConfigSource({
    file: options.file,
    ...(store.config && { store: store.config }),
    forgeFactories: { gitlab: (doc, token) => guarded(doc.id, gitlab(doc, token)) },
    revealToken: (id) => credentials.open(id),
    openSecret: (sealed) => vault.open(sealed),
    ...(options.log && { log: options.log }),
  })
  current = () => source.current()

  const refresh = async () => {
    try {
      await loadLimits()
    } catch (error) {
      options.log?.(`limits: ${error instanceof Error ? error.message : String(error)}`)
    }
    await source.refresh()
  }
  const pollMs = options.pollMs ?? 60_000
  const timer = pollMs > 0 ? setInterval(() => void refresh(), pollMs) : undefined
  timer?.unref?.()

  return {
    source,
    readOnly,
    refresh,
    stop() {
      clearInterval(timer)
      source.close()
    },
  }
}
