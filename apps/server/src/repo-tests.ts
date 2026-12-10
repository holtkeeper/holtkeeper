import type { RepoRef } from '@holtkeeper/forge'
import { repoTests, resolveRepoTests } from '@holtkeeper/settings'
import type { Store } from '@holtkeeper/store'

/** How `repo.tests` applies to a repository: whether tests are expected and, if not, why. */
export type RepoTestsFor = (repo: RepoRef) => Promise<{ expected: boolean; reason?: string }>

/**
 * Reads `repo.tests` for a repository. The settings are read on every call, so a change in the panel applies to the next decision.
 */
export function repoTestsFor(store: Pick<Store, 'settings'>): RepoTestsFor {
  return async (repo) => {
    const { expected, reason } = resolveRepoTests(await store.settings.list(repoTests.key), repo)
    return reason === undefined ? { expected } : { expected, reason }
  }
}

/** Whether a repository is meant to have tests; see `repoTestsFor`. */
export function testsExpectedFor(
  store: Pick<Store, 'settings'>,
): (repo: RepoRef) => Promise<boolean> {
  const read = repoTestsFor(store)
  return async (repo) => (await read(repo)).expected
}
