import type { Grant, Principal } from '@holtkeeper/access'

import type { AuthProvider } from './provider.ts'

/** What a test request says about its caller. */
export interface TestIdentity {
  user: string
  name?: string
  email?: string
  groups: string[]
}

/** How {@link testAuth} reads callers and grants. */
export interface TestAuthOptions {
  /** Default `x-forwarded-user`. */
  userHeader?: string
  /** Default `x-forwarded-preferred-username`; falls back to the user id. */
  nameHeader?: string
  /** Default `x-forwarded-email`. */
  emailHeader?: string
  /** Default `x-forwarded-groups`. */
  groupsHeader?: string
  /** Default `,`. */
  groupsSeparator?: string
  /** Grants per group; a caller gets the grants of every group they are in. */
  roles?: Record<string, Grant[]>
  /** Grants for every identified caller on top of their roles. */
  defaultGrants?: Grant[]
  /** Replaces `roles` and `defaultGrants` when given. */
  grants?: (identity: TestIdentity) => Grant[]
}

/**
 * Test-only provider: trusts identity headers on every request and gives the caller the grants of
 * their groups. Principal ids are `header:<user>`. Never use it outside tests.
 */
export function testAuth(options: TestAuthOptions = {}): AuthProvider {
  const {
    userHeader = 'x-forwarded-user',
    nameHeader = 'x-forwarded-preferred-username',
    emailHeader = 'x-forwarded-email',
    groupsHeader = 'x-forwarded-groups',
    groupsSeparator = ',',
    roles = {},
    defaultGrants = [],
  } = options
  const grantsFor =
    options.grants ??
    ((identity: TestIdentity) => [
      ...defaultGrants,
      ...identity.groups.flatMap((group) => roles[group] ?? []),
    ])

  return {
    name: 'test',
    async authenticate(request): Promise<Principal | undefined> {
      const user = request.headers.get(userHeader)?.trim()
      if (!user) return undefined
      const email = request.headers.get(emailHeader)?.trim() || undefined
      const identity: TestIdentity = {
        user,
        name: request.headers.get(nameHeader)?.trim() || undefined,
        email,
        groups: (request.headers.get(groupsHeader) ?? '')
          .split(groupsSeparator)
          .map((group) => group.trim())
          .filter(Boolean),
      }
      return {
        id: `header:${user}`,
        name: identity.name ?? user,
        ...(email ? { email } : {}),
        provider: 'header',
        grants: grantsFor(identity),
      }
    },
    info: () => ({ provider: 'test', methods: [] }),
  }
}
