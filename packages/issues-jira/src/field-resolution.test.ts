import { describe, expect, test } from 'bun:test'

import { jiraClient } from './client.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

interface FakeSite {
  fields?: { id: string; name: string; schema?: Record<string, unknown> }[]
  onScreen?: string[]
  createFields?: Record<string, unknown>[]
  status?: string
  transitions?: unknown[]
  url?: string
  users?: unknown[]
}

const NUMBER = { type: 'number' }
const TEXT = { type: 'string' }

const numberField = (name: string) => [{ id: 'customfield_1', name, schema: NUMBER }]

const move = (id: string, name: string, to: string) => ({ id, name, to: { name: to } })

const setup = (site: FakeSite) => {
  const writes: { path: string; body: Record<string, unknown> }[] = []
  const reads: string[] = []
  const catalog = site.fields ?? []
  const client = jiraClient({
    url: site.url ?? 'https://widgets.atlassian.net',
    auth: { kind: 'basic', email: 'bot@example.com', token: 'tok' },
    fetch: async (input, init) => {
      const { pathname } = new URL(input)
      const path = pathname.replace(/^\/rest\/api\/\d/u, '')
      if ((init?.method ?? 'GET') !== 'GET') {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >
        writes.push({ path, body })
        const sent = Object.keys(body['fields'] ?? {})
        const unknown = sent.filter((id) => id.includes(' ') || /^[A-Z]/u.test(id))
        if (unknown.length) {
          return json(
            { errors: Object.fromEntries(unknown.map((id) => [id, 'cannot be set, or unknown.'])) },
            400,
          )
        }
        return path === '/issue' ? json({ id: '1', key: 'WDG-1' }, 201) : json({})
      }
      reads.push(path)
      if (path === '/user/search') return json(site.users ?? [])
      if (path === '/field') return site.fields ? json(catalog) : json({}, 403)
      if (path === '/issue/WDG-1/transitions') return json({ transitions: site.transitions ?? [] })
      if (path === '/issue/createmeta/WDG/issuetypes') {
        return json({ issueTypes: [{ id: '3', name: 'Task' }] })
      }
      if (path === '/issue/createmeta/WDG/issuetypes/3') return json({ fields: site.createFields })
      if (path === '/issue/WDG-1') {
        const shown = catalog.filter((f) => site.onScreen?.includes(f.id))
        return json({
          key: 'WDG-1',
          editmeta: { fields: Object.fromEntries(shown.map((f) => [f.id, f])) },
          fields: { summary: 'Widget', project: { key: 'WDG' }, status: { name: site.status } },
        })
      }
      return json({}, 404)
    },
  })
  const update = async (fields: Record<string, unknown>) => {
    await client.updateIssue('WDG-1', { fields })
    return writes.at(-1)?.body['fields']
  }
  return { client, writes, reads, update }
}

describe('Jira number values', () => {
  test.each([
    ['Weight', '4,5', 4.5],
    ['Weight', '.5', 0.5],
    ['Weight', '1e3', 1000],
    ['Weight', '1,000', '1,000'],
    ['Weight', '5m', '5m'],
    ['Weight', '2d', '2d'],
    ['Effort (hours)', '4h', 4],
    ['Effort (hours)', '90m', 1.5],
    ['Effort (hours)', '2d', '2d'],
    ['Effort (minutes)', '2h', 120],
  ])('%s: %s is sent as %p', async (name, input, sent) => {
    expect(await setup({ fields: numberField(name) }).update({ [name]: input })).toEqual({
      customfield_1: sent,
    })
  })
})

describe('Jira field names', () => {
  test('a different qualifier or a partial name never selects another field', async () => {
    const site = setup({
      fields: [
        { id: 'customfield_1', name: 'Effort (Paint)', schema: NUMBER },
        { id: 'customfield_2', name: 'Spring Notes Owner', schema: TEXT },
      ],
      onScreen: ['customfield_1', 'customfield_2'],
    })
    expect(site.update({ 'Effort (Glue)': 5 })).rejects.toThrow('Effort (Paint) [customfield_1]')
    expect(site.update({ Notes: 'x' })).rejects.toThrow('Spring Notes Owner [customfield_2]')
    expect(await site.update({ Effort: 5 })).toEqual({ customfield_1: 5 })
  })

  test('a bracketed id wins over the name, and duplicate names on one screen are refused', async () => {
    const site = setup({
      fields: [
        { id: 'customfield_1', name: 'Points', schema: NUMBER },
        { id: 'customfield_2', name: 'Points', schema: NUMBER },
      ],
      onScreen: ['customfield_1', 'customfield_2'],
    })
    expect(await site.update({ 'Points [customfield_2]': 5 })).toEqual({ customfield_2: 5 })
    expect(site.update({ Points: 5 })).rejects.toThrow('Points [customfield_2]')
  })

  test('two keys of one field are refused before any write', async () => {
    const site = setup({ fields: [{ id: 'customfield_1', name: 'Points', schema: NUMBER }] })
    expect(site.update({ Points: 4, customfield_1: 5 })).rejects.toThrow('same Jira field')
    expect(site.writes).toEqual([])
  })

  test('a failed field catalog is not requested again for every write', async () => {
    const site = setup({})
    await site.update({ customfield_1: 1 })
    await site.update({ customfield_1: 2 })
    expect(site.reads.filter((path) => path === '/field')).toHaveLength(1)
  })
})

describe('Jira structured values', () => {
  test('sprint ids, objects in arrays and options with a slash keep their shape', async () => {
    const site = setup({
      fields: [
        {
          id: 'customfield_1',
          name: 'Sprint',
          schema: { type: 'array', items: 'string', custom: 'com.example:gh-sprint' },
        },
        { id: 'customfield_2', name: 'Painters', schema: { type: 'array', items: 'string' } },
        { id: 'customfield_3', name: 'Area', schema: { type: 'option-with-child' } },
      ],
    })
    expect(
      await site.update({ Sprint: '12', Painters: [{ accountId: 'u1' }], Area: 'N/A' }),
    ).toEqual({
      customfield_1: 12,
      customfield_2: [{ accountId: 'u1' }],
      customfield_3: { value: 'N/A' },
    })
    expect(await site.update({ Area: 'Metal > Spring' })).toEqual({
      customfield_3: { value: 'Metal', child: { value: 'Spring' } },
    })
  })

  test('Data Center descriptions keep their wiki markup', async () => {
    const site = setup({ url: 'https://jira.example.com', fields: [] })
    const description = '{code}\nint a;\n{code}'
    expect(await site.update({ description })).toEqual({ description })
  })

  test('create metadata keeps the Jira schema and a type passed as a field', async () => {
    const sprint = { type: 'array', items: 'json', custom: 'com.example:gh-sprint' }
    const site = setup({
      fields: [
        { id: 'customfield_1', name: 'Sprint', schema: sprint },
        { id: 'customfield_2', name: 'Points', schema: NUMBER },
        { id: 'customfield_3', name: 'Points', schema: NUMBER },
      ],
      createFields: [
        { fieldId: 'customfield_1', name: 'Sprint', schema: sprint },
        { fieldId: 'customfield_3', name: 'Points', schema: NUMBER },
      ],
    })
    await site.client.createIssue({
      projectKey: 'WDG',
      summary: 'Widget',
      fields: { Sprint: 12, Points: 3, 'Issue Type': 'Task' },
    })
    expect(site.writes[0]?.body['fields']).toMatchObject({
      issuetype: { name: 'Task' },
      customfield_1: 12,
      customfield_3: 3,
    })
  })
})

describe('Jira transition targets', () => {
  test('the current status is never left because another one contains its name', async () => {
    const site = setup({
      status: 'Final Paint',
      transitions: [move('7', 'Finish final paint', 'Approved Final Paint')],
    })
    expect(await site.client.transitionIssue('WDG-1', 'final paint')).toMatchObject({
      alreadyInStatus: true,
    })
    expect(site.writes).toEqual([])
  })

  test('a similar status is refused with the available ones', async () => {
    const site = setup({
      status: 'Open',
      transitions: [move('7', 'Undo', 'Not In Paint'), move('8', 'Reject', 'Glue -')],
    })
    expect(site.client.transitionIssue('WDG-1', 'In Paint')).rejects.toThrow('Not In Paint (7)')
    expect(site.client.transitionIssue('WDG-1', 'Glue +')).rejects.toThrow('Glue - (8)')
    expect(site.writes).toEqual([])
  })
})

describe('Jira ambiguous input', () => {
  test('duplicate names without issue metadata, empty names and conflicting values are refused', async () => {
    const site = setup({
      fields: [
        { id: 'customfield_1', name: 'Points', schema: NUMBER },
        { id: 'customfield_2', name: 'Points', schema: NUMBER },
        { id: 'customfield_3', name: 'Discount %', schema: NUMBER },
      ],
    })
    expect(site.update({ Points: 5 })).rejects.toThrow('Points [customfield_2]')
    expect(site.update({ '""': 5 })).rejects.toThrow('must not be empty')
    expect(
      site.client.updateIssue('WDG-1', { priority: 'High', fields: { Priority: 'Low' } }),
    ).rejects.toThrow('Two different values')
    expect(site.writes).toEqual([])
    expect(site.update({ 'Discount $': 5 })).rejects.toThrow('Discount $')
  })

  test('a similar person is refused, an exact one is resolved', async () => {
    const site = setup({
      fields: [{ id: 'customfield_1', name: 'Painter', schema: { type: 'user' } }],
      users: [{ accountId: 'u1', displayName: 'Alice Makerson' }],
    })
    expect(site.update({ Painter: 'Alice Maker' })).rejects.toThrow('Alice Makerson [u1]')
    expect(await site.update({ Painter: 'alice makerson' })).toEqual({
      customfield_1: { accountId: 'u1' },
    })
    expect(await site.update({ Painter: 'alice@example.com' })).toEqual({
      customfield_1: { accountId: 'u1' },
    })
  })
})
