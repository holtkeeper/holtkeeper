import { describe, expect, test } from 'bun:test'

import {
  OPENAI_COMPATIBLE,
  canRotate,
  filterProviders,
  savedDraft,
  toCreateInput,
  toDraft,
  toUpdateInput,
  validateDraft,
} from './form.ts'

describe('credential form', () => {
  test('an egress secret carries its placeholder and matching as options', () => {
    const draft = {
      ...toDraft(),
      name: 'Turbo',
      kind: 'egress-secret',
      url: 'http://turbo-cache.internal',
      secret: 'token',
    }
    expect(draft.egress.placeholder).toMatch(/^[0-9a-f-]{36}$/)
    expect(validateDraft(draft, true)).toEqual({})
    const input = toCreateInput({
      ...draft,
      egress: { ...draft.egress, placeholder: 'p'.repeat(16), methods: ['put'] },
    })
    expect(input.options).toEqual({ placeholder: 'p'.repeat(16), methods: ['PUT'] })
    expect(
      validateDraft(
        { ...draft, egress: { ...draft.egress, placeholder: 'short', targets: [] } },
        true,
      ),
    ).toEqual({
      placeholder: '16 to 128 letters, digits, ., _, ~ or -',
      targets: 'Pick at least one place',
    })
    const stored = toDraft({
      id: 'c',
      name: 'Turbo',
      kind: 'egress-secret',
      url: 'http://turbo-cache.internal',
      scope: { all: true },
      rotatable: false,
      options: { placeholder: 'q'.repeat(20), hosts: ['*.cache.test'], in: ['headers', 'url'] },
      createdAt: '2026-10-31T00:00:00.000Z',
      updatedAt: '2026-10-31T00:00:00.000Z',
    })
    expect(stored.egress).toEqual({
      placeholder: 'q'.repeat(20),
      hosts: ['*.cache.test'],
      paths: [],
      methods: [],
      targets: ['headers', 'url'],
    })
  })

  test('a new draft needs name and secret', () => {
    const draft = toDraft()
    expect(validateDraft(draft, true)).toEqual({
      name: 'Name is required',
      secret: 'Secret is required',
    })
    expect(validateDraft({ ...draft, name: 'x' }, false)).toEqual({})
  })

  test('validates url, scope and rotation days', () => {
    const draft = {
      ...toDraft(),
      name: 'x',
      secret: 's',
      url: 'nope',
      scope: { repos: [] },
      rotation: true,
      daysBefore: '90',
      lifetimeDays: '30',
    }
    expect(Object.keys(validateDraft(draft, true)).toSorted()).toEqual([
      'daysBefore',
      'scope',
      'url',
    ])
  })

  test('builds inputs', () => {
    const draft = {
      ...toDraft(),
      name: ' GitLab ',
      secret: 'glpat',
      expires: '2027-01-31',
      scope: { repos: ['w:g/**', 'w:g/**'] },
    }
    expect(toCreateInput(draft)).toEqual({
      name: 'GitLab',
      kind: 'gitlab',
      url: 'https://gitlab.com',
      scope: { repos: ['w:g/**'] },
      secret: 'glpat',
      expiresAt: '2027-01-31T00:00:00.000Z',
      rotation: { enabled: false, daysBefore: 14, lifetimeDays: 90 },
    })
    expect('secret' in toUpdateInput({ ...draft, secret: '' })).toBe(false)
  })
})

describe('AI provider credentials', () => {
  const stored = {
    id: 'c1',
    name: 'OpenRouter',
    kind: 'ai-sdk',
    url: 'https://openrouter.ai/api/v1',
    scope: { all: true },
    options: {
      provider: 'openrouter',
      package: '@openrouter/ai-sdk-provider',
      model: 'openai/gpt-5',
      maxConcurrency: 4,
      headers: { 'X-Team': 'games' },
    },
    rotatable: false,
    createdAt: '2026-10-30T00:00:00.000Z',
    updatedAt: '2026-10-30T00:00:00.000Z',
  }

  test('round-trips options, keeping the rest as advanced JSON and dropping model choices', () => {
    const draft = toDraft(stored)
    expect(draft.ai).toMatchObject({
      provider: 'openrouter',
      package: '@openrouter/ai-sdk-provider',
      baseUrl: '',
      custom: false,
    })
    expect(JSON.parse(draft.ai.advanced)).toEqual({
      maxConcurrency: 4,
      headers: { 'X-Team': 'games' },
    })
    expect(validateDraft(draft, false)).toEqual({})
    const { model: _model, ...kept } = stored.options
    expect(toUpdateInput(draft)).toMatchObject({ url: 'https://openrouter.ai/api/v1' })
    expect(toUpdateInput(draft).options).toEqual(kept)
  })

  test('needs a provider, a base URL for your own OpenAI-compatible one and valid JSON', () => {
    const draft = { ...toDraft(), name: 'x', secret: 's', kind: 'ai-sdk' }
    expect(validateDraft(draft, true)).toEqual({ provider: 'Choose a provider' })
    const custom = {
      ...draft,
      ai: { ...draft.ai, custom: true, provider: 'corp', advanced: '[1]' },
    }
    expect(validateDraft(custom, true)).toEqual({
      baseUrl: 'An OpenAI-compatible provider needs its base URL',
      advanced: 'Advanced options must be a JSON object',
    })
    const ready = {
      ...custom,
      ai: { ...custom.ai, baseUrl: 'https://llm.corp.test/v1', advanced: '' },
    }
    expect(validateDraft(ready, true)).toEqual({})
    expect(toCreateInput(ready)).toMatchObject({
      kind: 'ai-sdk',
      url: 'https://llm.corp.test/v1',
      options: {
        provider: 'corp',
        package: OPENAI_COMPATIBLE,
        baseUrl: 'https://llm.corp.test/v1',
      },
    })
  })

  test('provider search', () => {
    const providers = [
      { id: 'groq', name: 'Groq' },
      { id: 'openrouter', name: 'OpenRouter' },
      { id: 'nano-gpt', name: 'NanoGPT Router' },
    ]
    expect(filterProviders(providers, 'rout').map((p) => p.id)).toEqual(['openrouter', 'nano-gpt'])
    expect(filterProviders(providers, ' ')).toHaveLength(3)
  })
})

describe('rotation by kind', () => {
  test('only kinds the server rotates offer rotation, and the others save it off', () => {
    expect(canRotate('gitlab')).toBe(true)
    expect(canRotate('github')).toBe(false)
    expect(canRotate('other', { kind: 'other', rotatable: true })).toBe(true)
    expect(canRotate('github', { kind: 'gitlab', rotatable: true })).toBe(false)
    const draft = { ...toDraft(), kind: 'github', rotation: true, daysBefore: '0' }
    const saved = savedDraft(draft)
    expect(saved.rotation).toBe(false)
    expect(validateDraft(saved, false).daysBefore).toBeUndefined()
    expect(toCreateInput(saved).rotation?.enabled).toBe(false)
  })
})

describe('Jira credentials', () => {
  test('defaults to token-only bearer auth without requiring email', () => {
    const draft = {
      ...toDraft(undefined, 'jira'),
      url: 'https://jira.example.com',
      secret: 'jira-pat-token',
    }
    expect(draft.name).toBe('Jira')
    expect(draft.kind).toBe('jira')
    expect(draft.jira.authKind).toBe('bearer')
    expect(validateDraft(draft, true)).toEqual({})
    const input = toCreateInput(draft)
    expect(input.options).toEqual({ authKind: 'bearer' })
  })

  test('validates basic auth email and optional flavor and projects, and round-trips', () => {
    const draft = {
      ...toDraft(undefined, 'jira'),
      url: 'https://acme.atlassian.net',
      secret: 'api-token',
      jira: {
        authKind: 'basic' as const,
        email: '',
        flavor: 'cloud' as const,
        projects: ['abc', 'bad-key'],
      },
    }
    expect(validateDraft(draft, true)).toEqual({
      jiraEmail: 'Enter the account email address',
      jiraProjects: 'Use uppercase project keys like ABC',
    })
    const valid = {
      ...draft,
      jira: {
        authKind: 'basic' as const,
        email: 'jira-bot@example.com',
        flavor: 'cloud' as const,
        projects: ['abc', 'ABC', 'OPS_1'],
      },
    }
    expect(validateDraft(valid, true)).toEqual({})
    const input = toCreateInput(valid)
    expect(input.options).toEqual({
      authKind: 'basic',
      email: 'jira-bot@example.com',
      flavor: 'cloud',
      projects: ['ABC', 'OPS_1'],
    })
    const reloaded = toDraft({
      id: 'j1',
      name: 'Jira',
      kind: 'jira',
      url: 'https://acme.atlassian.net',
      scope: { all: true },
      rotatable: false,
      options: input.options,
      createdAt: '2026-12-22T10:00:00.000Z',
      updatedAt: '2026-12-22T10:00:00.000Z',
    })
    expect(reloaded.jira).toEqual({
      authKind: 'basic',
      email: 'jira-bot@example.com',
      flavor: 'cloud',
      projects: ['ABC', 'OPS_1'],
    })
  })
})
