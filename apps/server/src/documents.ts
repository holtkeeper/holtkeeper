import { scopeCoversRepo, scopeSpecificity } from '@holtkeeper/access'
import { confluenceFromCredential } from '@holtkeeper/confluence'
import type { HoltkeeperConfig } from '@holtkeeper/core'
import type { CredentialService } from '@holtkeeper/credentials'
import type { RepoRef } from '@holtkeeper/forge'
import { resolveSetting } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'
import {
  type DocumentSink,
  type DocumentSource,
  type TrackerDefinitionInput,
  trackersSchema,
} from '@holtkeeper/tracker'

interface DocumentDeps {
  config: HoltkeeperConfig
  store: Store
  credentials: Pick<CredentialService, 'reveal'>
}

async function confluenceFor({ store, credentials }: DocumentDeps, repo: RepoRef) {
  const credential = (await store.credentials.list())
    .filter((c) => c.kind === 'confluence' && scopeCoversRepo(c.scope, repo))
    .toSorted((a, b) => scopeSpecificity(b.scope) - scopeSpecificity(a.scope))[0]
  return credential
    ? confluenceFromCredential(credential, await credentials.reveal(credential.id))
    : undefined
}

/**
 * Document providers for a repository or fleet, from `confluence` credentials whose scope covers
 * it (the most specific one wins). More providers are added here as they appear.
 */
export const documentSourcesFor =
  (deps: DocumentDeps) =>
  async (repo: RepoRef): Promise<Record<string, DocumentSource>> => {
    const confluence = await confluenceFor(deps, repo)
    return confluence ? { confluence: confluence.source } : {}
  }

export const documentSinksFor =
  (deps: DocumentDeps) =>
  async (repo: RepoRef): Promise<Record<string, DocumentSink>> => {
    const confluence = await confluenceFor(deps, repo)
    return confluence ? { confluence: confluence.sink } : {}
  }

/** Tracker definitions from the scoped `trackers` setting. */
export const trackerDefinitionsFor =
  ({ store }: Pick<DocumentDeps, 'store'>) =>
  async (repo: RepoRef): Promise<TrackerDefinitionInput[]> => {
    const value = resolveSetting(await store.settings.list(), 'trackers', repo)?.value
    const parsed = trackersSchema.safeParse(value)
    return parsed.success ? parsed.data : []
  }
