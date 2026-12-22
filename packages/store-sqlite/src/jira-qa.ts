import type { Database } from 'bun:sqlite'

import type {
  JiraQaBoardRecord,
  JiraQaDeliveryRecord,
  JiraQaDeliveryStatus,
  JiraQaNoChangesPolicy,
  JiraQaRoundRecord,
  JiraQaStore,
} from '@holtkeeper/store'

interface BoardRow {
  credential_id: string
  board_id: number
  name: string
  type: JiraQaBoardRecord['type']
  project_key: string | null
  project_name: string | null
  url: string | null
  enabled: number
  activated_at: string | null
  testing_statuses: string
  language: string | null
  keep_english_terms: number | null
  on_no_changes: JiraQaNoChangesPolicy
  read_qa_comments: number
  instructions: string | null
  columns_json: string | null
  cursor_at: string | null
  last_error: string | null
  updated_at: string
  updated_by: string | null
}

interface RoundRow {
  credential_id: string
  issue_key: string
  round: number
  board_id: number | null
  transition_id: string
  status: string
  comment_id: string
  comment_url: string | null
  snapshots: string
  summary: string
  model: string | null
  cost_usd: number | null
  created_at: string
}

interface DeliveryRow {
  id: string
  credential_id: string
  board_id: number
  issue_key: string
  issue_title: string | null
  issue_url: string | null
  transition_id: string
  transition_status: string
  transition_at: string
  via: JiraQaDeliveryRecord['via']
  status: JiraQaDeliveryStatus
  attempts: number
  run_after: string
  claimed_by: string | null
  lease_until: string | null
  round: number | null
  repos: string
  comment_id: string | null
  comment_url: string | null
  skip_reason: string | null
  error: string | null
  model: string | null
  cost_usd: number | null
  created_at: string
  finished_at: string | null
}

const toBoard = (row: BoardRow): JiraQaBoardRecord => ({
  credentialId: row.credential_id,
  boardId: row.board_id,
  name: row.name,
  type: row.type,
  ...(row.project_key !== null && { projectKey: row.project_key }),
  ...(row.project_name !== null && { projectName: row.project_name }),
  ...(row.url !== null && { url: row.url }),
  enabled: row.enabled !== 0,
  ...(row.activated_at !== null && { activatedAt: row.activated_at }),
  testingStatuses: JSON.parse(row.testing_statuses),
  ...(row.language !== null && { language: row.language }),
  ...(row.keep_english_terms !== null && { keepEnglishTerms: row.keep_english_terms !== 0 }),
  onNoChanges: row.on_no_changes,
  readQaComments: row.read_qa_comments !== 0,
  ...(row.instructions !== null && { instructions: row.instructions }),
  ...(row.columns_json !== null && {
    columns: JSON.parse(row.columns_json),
  }),
  ...(row.cursor_at !== null && { cursorAt: row.cursor_at }),
  ...(row.last_error !== null && { lastError: row.last_error }),
  updatedAt: row.updated_at,
  ...(row.updated_by !== null && { updatedBy: row.updated_by }),
})

const toRound = (row: RoundRow): JiraQaRoundRecord => ({
  credentialId: row.credential_id,
  issueKey: row.issue_key,
  round: row.round,
  ...(row.board_id !== null && { boardId: row.board_id }),
  transitionId: row.transition_id,
  status: row.status,
  commentId: row.comment_id,
  ...(row.comment_url !== null && { commentUrl: row.comment_url }),
  snapshots: JSON.parse(row.snapshots),
  summary: JSON.parse(row.summary),
  ...(row.model !== null && { model: row.model }),
  ...(row.cost_usd !== null && { costUsd: row.cost_usd }),
  createdAt: row.created_at,
})

const toDelivery = (row: DeliveryRow): JiraQaDeliveryRecord => ({
  id: row.id,
  credentialId: row.credential_id,
  boardId: row.board_id,
  issueKey: row.issue_key,
  ...(row.issue_title !== null && { issueTitle: row.issue_title }),
  ...(row.issue_url !== null && { issueUrl: row.issue_url }),
  transitionId: row.transition_id,
  transitionStatus: row.transition_status,
  transitionAt: row.transition_at,
  via: row.via,
  status: row.status,
  attempts: row.attempts,
  runAfter: row.run_after,
  ...(row.claimed_by !== null && { claimedBy: row.claimed_by }),
  ...(row.lease_until !== null && { leaseUntil: row.lease_until }),
  ...(row.round !== null && { round: row.round }),
  repos: JSON.parse(row.repos),
  ...(row.comment_id !== null && { commentId: row.comment_id }),
  ...(row.comment_url !== null && { commentUrl: row.comment_url }),
  ...(row.skip_reason !== null && { skipReason: row.skip_reason }),
  ...(row.error !== null && { error: row.error }),
  ...(row.model !== null && { model: row.model }),
  ...(row.cost_usd !== null && { costUsd: row.cost_usd }),
  createdAt: row.created_at,
  ...(row.finished_at !== null && { finishedAt: row.finished_at }),
})

/** The SQLite `JiraQaStore`. */
export function sqliteJiraQa(db: Database): JiraQaStore {
  const sql = {
    listBoardsAll: db.query<BoardRow, []>(
      'SELECT * FROM jira_qa_boards ORDER BY name ASC, board_id ASC',
    ),
    listBoardsByCred: db.query<BoardRow, [string]>(
      'SELECT * FROM jira_qa_boards WHERE credential_id = ? ORDER BY name ASC, board_id ASC',
    ),
    getBoard: db.query<BoardRow, [string, number]>(
      'SELECT * FROM jira_qa_boards WHERE credential_id = ? AND board_id = ?',
    ),
    putBoard: db.prepare(
      `INSERT INTO jira_qa_boards (
         credential_id, board_id, name, type, project_key, project_name, url,
         enabled, activated_at, testing_statuses, language, keep_english_terms,
         on_no_changes, read_qa_comments, instructions, columns_json,
         cursor_at, last_error, updated_at, updated_by
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (credential_id, board_id) DO UPDATE SET
         name = excluded.name,
         type = excluded.type,
         project_key = excluded.project_key,
         project_name = excluded.project_name,
         url = excluded.url,
         enabled = excluded.enabled,
         activated_at = excluded.activated_at,
         testing_statuses = excluded.testing_statuses,
         language = excluded.language,
         keep_english_terms = excluded.keep_english_terms,
         on_no_changes = excluded.on_no_changes,
         read_qa_comments = excluded.read_qa_comments,
         instructions = excluded.instructions,
         columns_json = excluded.columns_json,
         cursor_at = excluded.cursor_at,
         last_error = excluded.last_error,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
    ),
    listRounds: db.query<RoundRow, [string, string]>(
      'SELECT * FROM jira_qa_rounds WHERE credential_id = ? AND issue_key = ? ORDER BY round ASC',
    ),
    addRound: db.prepare(
      `INSERT INTO jira_qa_rounds (
         credential_id, issue_key, round, board_id, transition_id, status,
         comment_id, comment_url, snapshots, summary, model, cost_usd, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
    ),
    enqueueDelivery: db.prepare(
      `INSERT INTO jira_qa_deliveries (
         id, credential_id, board_id, issue_key, issue_title, issue_url,
         transition_id, transition_status, transition_at, via, status, attempts,
         run_after, round, repos, comment_id, comment_url, skip_reason, error,
         model, cost_usd, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (credential_id, issue_key, transition_id) DO NOTHING`,
    ),
    getDelivery: db.query<DeliveryRow, [string]>('SELECT * FROM jira_qa_deliveries WHERE id = ?'),
    selectDue: db.query<DeliveryRow, [string, string, number]>(
      `SELECT * FROM jira_qa_deliveries
       WHERE (status = 'pending' AND run_after <= ?)
          OR (status = 'processing' AND lease_until <= ?)
       ORDER BY run_after ASC, created_at ASC, id ASC
       LIMIT ?`,
    ),
    claimOne: db.prepare(
      `UPDATE jira_qa_deliveries
       SET status = 'processing', attempts = attempts + 1, claimed_by = ?, lease_until = ?
       WHERE id = ?`,
    ),
    updateDelivery: db.prepare(
      `UPDATE jira_qa_deliveries SET
         status = ?,
         claimed_by = NULL,
         lease_until = NULL,
         finished_at = ?,
         run_after = ?,
         round = ?,
         repos = ?,
         comment_id = ?,
         comment_url = ?,
         skip_reason = ?,
         error = ?,
         model = ?,
         cost_usd = ?,
         issue_title = ?,
         issue_url = ?
       WHERE id = ?`,
    ),
  }

  return {
    listBoards: async (credentialId) =>
      (credentialId ? sql.listBoardsByCred.all(credentialId) : sql.listBoardsAll.all()).map(
        toBoard,
      ),

    getBoard: async (credentialId, boardId) => {
      const row = sql.getBoard.get(credentialId, boardId)
      return row ? toBoard(row) : undefined
    },

    async putBoard(board) {
      sql.putBoard.run(
        board.credentialId,
        board.boardId,
        board.name,
        board.type,
        board.projectKey ?? null,
        board.projectName ?? null,
        board.url ?? null,
        board.enabled ? 1 : 0,
        board.activatedAt ?? null,
        JSON.stringify(board.testingStatuses),
        board.language ?? null,
        board.keepEnglishTerms === undefined ? null : board.keepEnglishTerms ? 1 : 0,
        board.onNoChanges,
        board.readQaComments ? 1 : 0,
        board.instructions ?? null,
        board.columns ? JSON.stringify(board.columns) : null,
        board.cursorAt ?? null,
        board.lastError ?? null,
        board.updatedAt,
        board.updatedBy ?? null,
      )
    },

    listRounds: async (credentialId, issueKey) =>
      sql.listRounds.all(credentialId, issueKey).map(toRound),

    addRound: async (round) =>
      sql.addRound.run(
        round.credentialId,
        round.issueKey,
        round.round,
        round.boardId ?? null,
        round.transitionId,
        round.status,
        round.commentId,
        round.commentUrl ?? null,
        JSON.stringify(round.snapshots),
        JSON.stringify(round.summary),
        round.model ?? null,
        round.costUsd ?? null,
        round.createdAt,
      ).changes > 0,

    async enqueueDelivery(input) {
      const id = input.id ?? crypto.randomUUID()
      const res = sql.enqueueDelivery.run(
        id,
        input.credentialId,
        input.boardId,
        input.issueKey,
        input.issueTitle ?? null,
        input.issueUrl ?? null,
        input.transitionId,
        input.transitionStatus,
        input.transitionAt,
        input.via,
        input.runAfter,
        input.round ?? null,
        JSON.stringify(input.repos),
        input.commentId ?? null,
        input.commentUrl ?? null,
        input.skipReason ?? null,
        input.error ?? null,
        input.model ?? null,
        input.costUsd ?? null,
        input.createdAt,
      )
      if (res.changes === 0) return undefined
      const row = sql.getDelivery.get(id)
      return row ? toDelivery(row) : undefined
    },

    async claimDeliveries(holder, now, leaseUntil, limit = 10) {
      return db
        .transaction(() => {
          const due = sql.selectDue.all(now, now, limit)
          return due.map((item) => {
            sql.claimOne.run(holder, leaseUntil, item.id)
            return toDelivery(sql.getDelivery.get(item.id)!)
          })
        })
        .immediate()
    },

    async finishDelivery(id, patch) {
      const current = sql.getDelivery.get(id)
      if (!current) return undefined
      sql.updateDelivery.run(
        patch.status,
        patch.finishedAt ?? current.finished_at,
        patch.runAfter ?? current.run_after,
        patch.round ?? current.round,
        patch.repos ? JSON.stringify(patch.repos) : current.repos,
        patch.commentId ?? current.comment_id,
        patch.commentUrl ?? current.comment_url,
        patch.skipReason ?? current.skip_reason,
        patch.error ?? current.error,
        patch.model ?? current.model,
        patch.costUsd ?? current.cost_usd,
        patch.issueTitle ?? current.issue_title,
        patch.issueUrl ?? current.issue_url,
        id,
      )
      const next = sql.getDelivery.get(id)
      return next ? toDelivery(next) : undefined
    },

    async listDeliveries(filter = {}) {
      const clauses: string[] = []
      const params: (string | number)[] = []
      if (filter.credentialId) {
        clauses.push('credential_id = ?')
        params.push(filter.credentialId)
      }
      if (filter.boardId !== undefined) {
        clauses.push('board_id = ?')
        params.push(filter.boardId)
      }
      if (filter.issueKey) {
        clauses.push('issue_key = ?')
        params.push(filter.issueKey)
      }
      if (filter.status) {
        clauses.push('status = ?')
        params.push(filter.status)
      }
      if (filter.since) {
        clauses.push('created_at >= ?')
        params.push(filter.since)
      }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
      params.push(filter.limit ?? 50)
      return db
        .query<DeliveryRow, (string | number)[]>(
          `SELECT * FROM jira_qa_deliveries ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .all(...params)
        .map(toDelivery)
    },
  }
}
