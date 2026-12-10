import type { Database } from 'bun:sqlite'

import type { ActivityStore, RepoActivityDay } from '@holtkeeper/store'
import { checkActivityRows } from '@holtkeeper/store'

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
  last_at: string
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
  lastAt: row.last_at,
})

/** The SQLite `ActivityStore`: one row per repository, day and forge user in `forge_activity`. */
export function sqliteActivity(db: Database): ActivityStore {
  const sql = {
    clear: db.prepare('DELETE FROM forge_activity WHERE forge = ? AND repo_path = ? AND day >= ?'),
    insert: db.prepare(
      `INSERT INTO forge_activity (forge, repo_path, user_id, username, day, commits,
         merge_requests, reviews, comments, last_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    prune: db.prepare('DELETE FROM forge_activity WHERE day < ?'),
  }
  const replace = db.transaction(
    (repo: { forge: string; path: string }, fromDay: string, rows: readonly RepoActivityDay[]) => {
      sql.clear.run(repo.forge, repo.path, fromDay)
      for (const row of rows)
        sql.insert.run(
          row.forge,
          row.path,
          row.userId,
          row.username,
          row.day,
          row.commits,
          row.mergeRequests,
          row.reviews,
          row.comments,
          row.lastAt,
        )
    },
  )
  return {
    async replaceFrom(repo, fromDay, rows) {
      checkActivityRows(repo, fromDay, rows)
      replace.immediate(repo, fromDay, rows)
    },
    async forUsers(users, sinceDay) {
      if (!users.length) return []
      return db
        .query<ActivityRow, [string, string]>(
          `SELECT a.* FROM forge_activity a
           JOIN json_each(?) u
             ON a.forge = json_extract(u.value, '$[0]') AND a.user_id = json_extract(u.value, '$[1]')
           WHERE a.day >= ?
           ORDER BY a.forge, a.repo_path, a.day, a.user_id`,
        )
        .all(JSON.stringify(users.map((user) => [user.forge, user.userId])), sinceDay)
        .map(toDay)
    },
    async prune(beforeDay) {
      return sql.prune.run(beforeDay).changes
    },
  }
}
