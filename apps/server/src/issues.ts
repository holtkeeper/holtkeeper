import { scopeCoversRepo, scopeSpecificity } from '@holtkeeper/access'
import type { RepoRef } from '@holtkeeper/forge'
import { type IssueTracker, cachedTracker } from '@holtkeeper/issues'
import { JIRA_CREDENTIAL_KIND, jiraFromCredential } from '@holtkeeper/issues-jira'

import { atlassianCredentialFetch } from './atlassian-limits.ts'
import { type ServerDeps } from './context.ts'

/**
 * The issue tracker of a repository: the most specific `jira` credential whose scope covers it,
 * behind the store's key-value cache when there is one. `undefined` without such a credential or
 * when it cannot be opened, so release pages and tools fall back to plain ticket keys.
 */
export const issueTrackerFor =
  ({ store, credentials, limiter }: Pick<ServerDeps, 'store' | 'credentials' | 'limiter'>) =>
  async (repo: RepoRef): Promise<IssueTracker | undefined> => {
    const credential = (await store.credentials.list())
      .filter((item) => item.kind === JIRA_CREDENTIAL_KIND && scopeCoversRepo(item.scope, repo))
      .toSorted((a, b) => scopeSpecificity(b.scope) - scopeSpecificity(a.scope))[0]
    if (!credential) return undefined
    try {
      const [secret, fetchImpl] = await Promise.all([
        credentials.reveal(credential.id),
        atlassianCredentialFetch({ store, ...(limiter ? { limiter } : {}) }, credential),
      ])
      const tracker = jiraFromCredential(credential, secret, { fetch: fetchImpl })
      return store.kv
        ? cachedTracker(tracker, store.kv, {
            namespace: `${credential.id}:${credential.updatedAt}`,
          })
        : tracker
    } catch (error) {
      console.error(
        `issues: jira credential "${credential.name}" unusable: ${error instanceof Error ? error.message : String(error)}`,
      )
      return undefined
    }
  }
