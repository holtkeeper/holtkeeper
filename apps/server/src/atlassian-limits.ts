import {
  type LimitPolicy,
  type LimitedCredential,
  type Limiter,
  limitFetch,
  limitsCredentialsSetting,
  resolveLimitPolicy,
} from '@holtkeeper/limits'
import type { SettingEntry, Store } from '@holtkeeper/store'

export type AtlassianFetch = (input: string, init: RequestInit) => Promise<Response>

export function globalLimits(
  entries: readonly SettingEntry[],
): Record<string, LimitPolicy> | undefined {
  const entry = entries.find(
    (e) => e.key === 'limits.credentials' && e.scope.all === true && !e.secret,
  )
  if (!entry) return undefined
  const parsed = limitsCredentialsSetting.schema.safeParse(entry.value)
  return parsed.success ? parsed.data : undefined
}

export async function atlassianCredentialFetch(
  deps: { limiter?: Limiter; store: Pick<Store, 'settings'> },
  credential: LimitedCredential,
  base: AtlassianFetch = fetch,
): Promise<AtlassianFetch> {
  if (!deps.limiter) return base
  const entries = await deps.store.settings.list('limits.credentials')
  const policy = resolveLimitPolicy(credential, globalLimits(entries))
  const wrapped = limitFetch(base, deps.limiter, credential.id, policy)
  return (input, init) => wrapped(input, init)
}

export function atlassianPersonalFetch(
  limiter: Limiter | undefined,
  principalId: string,
  base: AtlassianFetch = fetch,
): AtlassianFetch {
  if (!limiter) return base
  const key = `jira-user:${principalId}`
  const policy = resolveLimitPolicy({ id: key, kind: 'jira' })
  const wrapped = limitFetch(base, limiter, key, policy)
  return (input, init) => wrapped(input, init)
}
