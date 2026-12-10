import { describe, expect, test } from 'bun:test'

import type { User } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'

import { touchLastSeen } from './people.ts'

const user = (patch: Partial<User> = {}): User => ({
  id: 'u1',
  name: 'Widget Dev',
  grants: [],
  disabled: false,
  sessionVersion: 1,
  createdAt: '2026-10-01T00:00:00.000Z',
  ...patch,
})

const now = () => new Date('2026-10-29T12:00:00.000Z')

describe('people views', () => {
  test('a failing lastSeenAt write is swallowed', async () => {
    const store = memoryStore()
    const failing = {
      ...store.users,
      touchUser: async () => {
        throw new Error('read-only replica')
      },
    }
    expect(await touchLastSeen({ store: failing, now }, user())).toBeUndefined()
  })
})
