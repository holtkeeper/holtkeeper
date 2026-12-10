import { describe, expect, test } from 'bun:test'

import { testAuth } from './testing.ts'

const request = (headers: Record<string, string>) => new Request('http://x', { headers })

describe('testAuth', () => {
  const provider = testAuth({
    roles: {
      admins: [{ scope: { all: true }, actions: ['*'] }],
      widgets: [{ scope: { repos: ['widgets/**'] }, actions: ['audits:read', 'audits:run'] }],
    },
    defaultGrants: [{ scope: { all: true }, actions: ['repos:read'] }],
  })

  test('builds a principal from headers and maps groups to grants', async () => {
    const principal = await provider.authenticate(
      request({
        'x-forwarded-user': 'jane',
        'x-forwarded-email': 'jane@example.com',
        'x-forwarded-groups': 'widgets, unknown',
      }),
    )
    expect(principal).toEqual({
      id: 'header:jane',
      name: 'jane',
      email: 'jane@example.com',
      provider: 'header',
      grants: [
        { scope: { all: true }, actions: ['repos:read'] },
        { scope: { repos: ['widgets/**'] }, actions: ['audits:read', 'audits:run'] },
      ],
    })
  })

  test('requests without a user are anonymous', async () => {
    expect(await provider.authenticate(request({}))).toBeUndefined()
    expect(provider.info()).toEqual({ provider: 'test', methods: [] })
  })

  test('supports custom headers and a grants function', async () => {
    const custom = testAuth({
      userHeader: 'remote-user',
      nameHeader: 'remote-name',
      groupsHeader: 'remote-groups',
      groupsSeparator: '|',
      grants: (identity) => [{ scope: { repos: identity.groups }, actions: ['audits:read'] }],
    })
    const principal = await custom.authenticate(
      request({ 'remote-user': 'u1', 'remote-name': 'Jane', 'remote-groups': 'a|b' }),
    )
    expect(principal).toMatchObject({ name: 'Jane', grants: [{ scope: { repos: ['a', 'b'] } }] })
  })
})
