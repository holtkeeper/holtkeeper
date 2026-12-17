import { expect, test } from 'bun:test'

import { gitlab } from './gitlab.ts'

interface Call {
  method: string
  url: URL
  headers: Headers
  body?: unknown
}

function setup(respond: (call: Call) => Response) {
  const calls: Call[] = []
  const definition = gitlab({
    url: 'https://forge.test',
    token: 'bot-token',
    retries: 0,
    fetch: async (input, init) => {
      const call: Call = {
        method: init?.method ?? 'GET',
        url: new URL(input),
        headers: new Headers(init?.headers),
        ...(typeof init?.body === 'string' && { body: JSON.parse(init.body) as unknown }),
      }
      calls.push(call)
      return respond(call)
    },
  })
  const person = definition.withAccessToken?.('person-token').create()
  if (!person) throw new Error('no person forge')
  return { calls, person }
}

test('withAccessToken acts with the bearer token and never sends the bot token', async () => {
  const { calls, person } = setup(() => Response.json([]))
  await person.listMemberRepositories?.({ minRole: 'developer' })
  expect(calls[0]?.headers.get('authorization')).toBe('Bearer person-token')
  expect(calls[0]?.headers.has('private-token')).toBe(false)
  expect(calls[0]?.url.searchParams.get('min_access_level')).toBe('30')
})

test('grantAccess adds a member', async () => {
  const { calls, person } = setup(() => Response.json({}, { status: 201 }))
  await person.grantAccess?.('shapes/circle', '7', 'developer')
  expect(calls.map((call) => [call.method, call.url.pathname, call.body])).toEqual([
    ['POST', '/api/v4/projects/shapes%2Fcircle/members', { user_id: 7, access_level: 30 }],
  ])
})

test.each([
  [20, ['POST', 'GET', 'PUT']],
  [40, ['POST', 'GET']],
])('grantAccess raises a lower role only (had %d)', async (level, methods) => {
  const { calls, person } = setup((call) =>
    call.method === 'POST'
      ? Response.json({ message: 'Member already exists' }, { status: 409 })
      : Response.json({ access_level: level }),
  )
  await person.grantAccess?.('shapes/circle', '7', 'developer')
  expect(calls.map((call) => call.method)).toEqual(methods)
})

test('grantAccess passes a refusal on', async () => {
  const { person } = setup(() => Response.json({ message: '403 Forbidden' }, { status: 403 }))
  expect(person.grantAccess?.('shapes/circle', '7', 'developer')).rejects.toMatchObject({
    status: 403,
  })
})

const record = (into: string[]) => async (url: string) => {
  into.push(url)
  return Response.json([])
}

test('a fetch given with the token replaces the shared one', async () => {
  const shared: string[] = []
  const personal: string[] = []
  const definition = gitlab({ url: 'https://forge.test', token: 't', fetch: record(shared) })
  await definition
    .withAccessToken?.('person-token', record(personal))
    .create()
    .listMemberRepositories?.()
  expect([shared.length, personal.length]).toEqual([0, 1])
})
