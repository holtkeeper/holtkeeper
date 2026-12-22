import type { MyFigmaIndexStatusView } from '@holtkeeper/api'
import { type FigmaClient, type FigmaProjectFile } from '@holtkeeper/figma'
import { z } from 'zod'

import type { ServerDeps } from '../context.ts'
import { type LeaderDuty, periodicDuty } from '../leader.ts'
import { userFigmaServiceFor } from './user-connection.ts'

const FIGMA_INDEX_INTERVAL_MS = 10 * 60_000
const MAX_FILES_PER_SWEEP = 25
const INDEX_CONCURRENCY = 2

const headVersionSchema = z.object({ version: z.string() })

async function mapLimited<T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      // oxlint-disable-next-line no-await-in-loop -- bounded worker pool
      await run(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

export interface FigmaIndexer {
  sweep(opts?: { principalId?: string; refreshScopes?: boolean }): Promise<MyFigmaIndexStatusView>
  triggerBackground(opts?: { principalId?: string; refreshScopes?: boolean }): void
}

const indexers = new WeakMap<ServerDeps, FigmaIndexer>()

export function figmaIndexerFor(deps: ServerDeps): FigmaIndexer {
  const existing = indexers.get(deps)
  if (existing) return existing
  const created = createFigmaIndexer(deps)
  indexers.set(deps, created)
  return created
}

function createFigmaIndexer(deps: ServerDeps): FigmaIndexer {
  const userFigma = userFigmaServiceFor(deps)
  let runningPromise: Promise<MyFigmaIndexStatusView> | undefined

  const isFileIndexed = async (fileKey: string): Promise<boolean> => {
    const rawHead = await userFigma.sharedCache.get(`figma:head:${fileKey}`)
    const parsedHead = headVersionSchema.safeParse(rawHead)
    if (!parsedHead.success) return false
    const idx = await userFigma.sharedCache.get(`figma:index:${fileKey}:${parsedHead.data.version}`)
    return Array.isArray(idx)
  }

  const runSweep = async (opts?: {
    principalId?: string
    refreshScopes?: boolean
  }): Promise<MyFigmaIndexStatusView> => {
    const allCallers = await userFigma.listConnectedCallers()
    if (!allCallers.length) {
      const empty: MyFigmaIndexStatusView = {
        indexedFiles: 0,
        trackedFiles: 0,
        lastIndexedAt: deps.now().toISOString(),
        running: false,
      }
      await userFigma.saveIndexStatus(empty)
      return empty
    }

    const orderedCallers = opts?.principalId
      ? [
          ...allCallers.filter((c) => c.principalId === opts.principalId),
          ...allCallers.filter((c) => c.principalId !== opts.principalId),
        ]
      : allCallers

    const candidateClients = new Map<string, FigmaClient>()
    const registerCandidate = (fileKey: string, client: FigmaClient) => {
      if (!candidateClients.has(fileKey)) candidateClients.set(fileKey, client)
    }

    for (const caller of orderedCallers) {
      const shouldRefresh = opts?.refreshScopes !== false
      const byKey = new Map<string, FigmaProjectFile>()
      const add = (file: FigmaProjectFile) => {
        if (!byKey.has(file.key)) byKey.set(file.key, file)
      }

      for (const teamId of caller.teamIds) {
        // oxlint-disable-next-line no-await-in-loop -- bounded per user team
        const projects = await caller.client
          .listTeamProjects(teamId, { refresh: shouldRefresh })
          .catch(() => [])
        for (const project of projects) {
          // oxlint-disable-next-line no-await-in-loop -- bounded per project
          const files = await caller.client
            .listProjectFiles(
              project.id,
              { projectName: project.name, teamId },
              { refresh: shouldRefresh },
            )
            .catch(() => [])
          for (const file of files) add(file)
        }
      }

      for (const projectId of caller.projectIds) {
        // oxlint-disable-next-line no-await-in-loop -- bounded per user project
        const files = await caller.client
          .listProjectFiles(projectId, undefined, { refresh: shouldRefresh })
          .catch(() => [])
        for (const file of files) add(file)
      }

      for (const recent of caller.recentFiles) {
        add({
          key: recent.fileKey,
          name: recent.name,
          url: recent.url,
          ...(recent.thumbnailUrl ? { thumbnailUrl: recent.thumbnailUrl } : {}),
          ...(recent.lastModified ? { lastModified: recent.lastModified } : {}),
        })
      }

      const catalogFiles = [...byKey.values()]
      // oxlint-disable-next-line no-await-in-loop -- persist user catalog snapshot
      await userFigma.saveUserCatalogFiles(caller.principalId, catalogFiles)
      for (const file of catalogFiles) registerCandidate(file.key, caller.client)
    }

    const knownKeys = await userFigma.listKnownFileKeys()
    const fallbackClient = orderedCallers[0]!.client
    for (const key of knownKeys) registerCandidate(key, fallbackClient)

    const allKeys = [...candidateClients.keys()]
    const indexedState = await Promise.all(
      allKeys.map(async (key) => ({ key, indexed: await isFileIndexed(key) })),
    )
    const unindexedKeys = indexedState.filter((item) => !item.indexed).map((item) => item.key)
    const staleCheckKeys = indexedState.filter((item) => item.indexed).map((item) => item.key)
    const sweepQueue = [...unindexedKeys, ...staleCheckKeys].slice(0, MAX_FILES_PER_SWEEP)

    await mapLimited(sweepQueue, INDEX_CONCURRENCY, async (fileKey) => {
      const client = candidateClients.get(fileKey)
      if (!client) return
      try {
        const head = await client.getFileHead(fileKey, { refresh: true })
        const warm = await client.getCachedFileIndex(fileKey)
        if (!warm) {
          await client.getFileIndex(fileKey)
          await client.getTokens(fileKey).catch(() => undefined)
        }
        await userFigma.rememberKnownFile({ fileKey, name: head.name })
      } catch {
        // Skip files that deny access (403) or fail transiently.
      }
    })

    const finalStates = await Promise.all(allKeys.map((key) => isFileIndexed(key)))
    const status: MyFigmaIndexStatusView = {
      indexedFiles: finalStates.filter(Boolean).length,
      trackedFiles: allKeys.length,
      lastIndexedAt: deps.now().toISOString(),
      running: false,
    }
    await userFigma.saveIndexStatus(status)
    return status
  }

  const sweep = (opts?: {
    principalId?: string
    refreshScopes?: boolean
  }): Promise<MyFigmaIndexStatusView> => {
    if (runningPromise) return runningPromise
    runningPromise = runSweep(opts).finally(() => {
      runningPromise = undefined
    })
    return runningPromise
  }

  return {
    sweep,
    triggerBackground(opts) {
      const work = sweep({ ...opts, refreshScopes: opts?.refreshScopes ?? false })
        .then(() => undefined)
        .catch(() => undefined)
      deps.onBackground?.(work)
    },
  }
}

export function figmaIndexDuty(deps: ServerDeps, log?: (line: string) => void): LeaderDuty {
  return periodicDuty(
    'figma index',
    async () => {
      await figmaIndexerFor(deps).sweep()
    },
    {
      intervalMs: FIGMA_INDEX_INTERVAL_MS,
      ...(log ? { log } : {}),
    },
  )
}
