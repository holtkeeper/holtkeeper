import type { PeopleSummary } from '@holtkeeper/api'
import { useQuery } from '@tanstack/react-query'

import { request } from './client.ts'
import { keys } from './queries.ts'

const peopleApi = {
  summary: () => request<PeopleSummary>('GET', '/api/auth/admin/summary'),
}

/** The People strip: users per role and the last access sync. */
export const usePeopleSummary = (enabled = true) =>
  useQuery({ queryKey: [...keys.users, 'summary'], queryFn: peopleApi.summary, enabled })
