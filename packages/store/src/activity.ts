import type { ActivityStore, RepoActivityDay } from './types.ts'

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Orders activity rows by forge, path, day and user id, as every `ActivityStore` returns them. */
export const byActivityRow = (a: RepoActivityDay, b: RepoActivityDay): number =>
  compare(a.forge, b.forge) ||
  compare(a.path, b.path) ||
  compare(a.day, b.day) ||
  compare(a.userId, b.userId)

/** Throws unless every row belongs to the repository and is on `fromDay` or later. */
export function checkActivityRows(
  repo: { forge: string; path: string },
  fromDay: string,
  rows: readonly RepoActivityDay[],
): void {
  for (const row of rows) {
    if (row.forge !== repo.forge || row.path !== repo.path)
      throw new Error(
        `activity row of ${row.forge}:${row.path} given for ${repo.forge}:${repo.path}`,
      )
    if (row.day < fromDay) throw new Error(`activity row of ${row.day} is before ${fromDay}`)
  }
}

export function memoryActivity(): ActivityStore {
  let rows: RepoActivityDay[] = []
  return {
    async replaceFrom(repo, fromDay, next) {
      checkActivityRows(repo, fromDay, next)
      rows = [
        ...rows.filter(
          (row) => row.forge !== repo.forge || row.path !== repo.path || row.day < fromDay,
        ),
        ...next.map((row) => ({ ...row })),
      ]
    },
    async forUsers(users, sinceDay) {
      const wanted = new Set(users.map((user) => `${user.forge}\n${user.userId}`))
      return rows
        .filter((row) => row.day >= sinceDay && wanted.has(`${row.forge}\n${row.userId}`))
        .map((row) => ({ ...row }))
        .toSorted(byActivityRow)
    },
    async prune(beforeDay) {
      const before = rows.length
      rows = rows.filter((row) => row.day >= beforeDay)
      return before - rows.length
    },
  }
}
