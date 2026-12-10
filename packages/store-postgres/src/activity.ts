import type { ActivityStore, RepoActivityDay } from '@holtkeeper/store'
import { checkActivityRows } from '@holtkeeper/store'

import { type PgTimestamp, iso } from './rows.ts'
import type { Db } from './tables.ts'

interface ActivityRow {
  forge: string
  repo_path: string
  user_id: string
  username: string
  day: string
  commits: number
  merge_requests: number
  reviews: number
  comments: number
  last_at: PgTimestamp
}

const toDay = (row: ActivityRow): RepoActivityDay => ({
  forge: row.forge,
  path: row.repo_path,
  userId: row.user_id,
  username: row.username,
  day: row.day,
  commits: row.commits,
  mergeRequests: row.merge_requests,
  reviews: row.reviews,
  comments: row.comments,
  lastAt: iso(row.last_at),
})

/** The Postgres `ActivityStore`: one row per repository, day and forge user in `forge_activity`. */
export function postgresActivity(db: () => Promise<Db>): ActivityStore {
  return {
    async replaceFrom(repo, fromDay, rows) {
      checkActivityRows(repo, fromDay, rows)
      const { sql, t } = await db()
      await sql.begin(async (tx) => {
        await tx`DELETE FROM ${t.forgeActivity}
          WHERE forge = ${repo.forge} AND repo_path = ${repo.path} AND day >= ${fromDay}`
        if (!rows.length) return
        await tx`
          INSERT INTO ${t.forgeActivity} (forge, repo_path, user_id, username, day, commits,
            merge_requests, reviews, comments, last_at)
          SELECT r.forge, r.repo_path, r.user_id, r.username, r.day, r.commits, r.merge_requests,
            r.reviews, r.comments, r.last_at
          FROM jsonb_to_recordset(${tx.json(
            rows.map((row) => ({
              forge: row.forge,
              repo_path: row.path,
              user_id: row.userId,
              username: row.username,
              day: row.day,
              commits: row.commits,
              merge_requests: row.mergeRequests,
              reviews: row.reviews,
              comments: row.comments,
              last_at: row.lastAt,
            })),
          )}::jsonb) AS r(forge text, repo_path text, user_id text, username text, day text,
            commits integer, merge_requests integer, reviews integer, comments integer,
            last_at timestamptz)`
      })
    },
    async forUsers(users, sinceDay) {
      if (!users.length) return []
      const { sql, t } = await db()
      const rows: ActivityRow[] = await sql`
        SELECT a.* FROM ${t.forgeActivity} a
        JOIN jsonb_to_recordset(${sql.json(users)}::jsonb) AS u(forge text, "userId" text)
          ON a.forge = u.forge AND a.user_id = u."userId"
        WHERE a.day >= ${sinceDay}
        ORDER BY a.forge COLLATE "C", a.repo_path COLLATE "C", a.day, a.user_id COLLATE "C"`
      return rows.map(toDay)
    },
    async prune(beforeDay) {
      const { sql, t } = await db()
      const deleted =
        await sql`DELETE FROM ${t.forgeActivity} WHERE day < ${beforeDay} RETURNING day`
      return deleted.length
    },
  }
}
