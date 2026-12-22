import type {
  JiraQaBoardColumn,
  JiraQaBoardRecord,
  JiraQaDeliveryRecord,
  JiraQaDeliveryStatus,
  JiraQaNoChangesPolicy,
  JiraQaRoundRecord,
  JiraQaStore,
} from '@holtkeeper/store'

import { type PgTimestamp, iso } from './rows.ts'
import type { Db } from './tables.ts'

interface BoardRow {
  credential_id: string
  board_id: number
  name: string
  type: JiraQaBoardRecord['type']
  project_key: string | null
  project_name: string | null
  url: string | null
  enabled: boolean
  activated_at: PgTimestamp | null
  testing_statuses: string[] | string
  language: string | null
  keep_english_terms: boolean | null
  on_no_changes: JiraQaNoChangesPolicy
  read_qa_comments: boolean
  instructions: string | null
  columns_json: JiraQaBoardColumn[] | string | null
  cursor_at: PgTimestamp | null
  last_error: string | null
  updated_at: PgTimestamp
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
  snapshots: unknown[] | string
  summary: unknown
  model: string | null
  cost_usd: number | null
  created_at: PgTimestamp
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
  transition_at: PgTimestamp
  via: JiraQaDeliveryRecord['via']
  status: JiraQaDeliveryStatus
  attempts: number
  run_after: PgTimestamp
  claimed_by: string | null
  lease_until: PgTimestamp | null
  round: number | null
  repos: string[] | string
  comment_id: string | null
  comment_url: string | null
  skip_reason: string | null
  error: string | null
  model: string | null
  cost_usd: number | null
  created_at: PgTimestamp
  finished_at: PgTimestamp | null
}

const toBoard = (row: BoardRow): JiraQaBoardRecord => {
  const columns: JiraQaBoardColumn[] | undefined =
    row.columns_json === null || row.columns_json === undefined
      ? undefined
      : typeof row.columns_json === 'string'
        ? JSON.parse(row.columns_json)
        : row.columns_json
  const testingStatuses: string[] =
    typeof row.testing_statuses === 'string'
      ? JSON.parse(row.testing_statuses)
      : row.testing_statuses
  return {
    credentialId: row.credential_id,
    boardId: row.board_id,
    name: row.name,
    type: row.type,
    ...(row.project_key !== null && { projectKey: row.project_key }),
    ...(row.project_name !== null && { projectName: row.project_name }),
    ...(row.url !== null && { url: row.url }),
    enabled: row.enabled,
    ...(row.activated_at !== null && { activatedAt: iso(row.activated_at) }),
    testingStatuses,
    ...(row.language !== null && { language: row.language }),
    ...(row.keep_english_terms !== null && { keepEnglishTerms: row.keep_english_terms }),
    onNoChanges: row.on_no_changes,
    readQaComments: row.read_qa_comments,
    ...(row.instructions !== null && { instructions: row.instructions }),
    ...(columns !== undefined && { columns }),
    ...(row.cursor_at !== null && { cursorAt: iso(row.cursor_at) }),
    ...(row.last_error !== null && { lastError: row.last_error }),
    updatedAt: iso(row.updated_at),
    ...(row.updated_by !== null && { updatedBy: row.updated_by }),
  }
}

const toRound = (row: RoundRow): JiraQaRoundRecord => ({
  credentialId: row.credential_id,
  issueKey: row.issue_key,
  round: row.round,
  ...(row.board_id !== null && { boardId: row.board_id }),
  transitionId: row.transition_id,
  status: row.status,
  commentId: row.comment_id,
  ...(row.comment_url !== null && { commentUrl: row.comment_url }),
  snapshots: typeof row.snapshots === 'string' ? JSON.parse(row.snapshots) : row.snapshots,
  summary: typeof row.summary === 'string' ? JSON.parse(row.summary) : row.summary,
  ...(row.model !== null && { model: row.model }),
  ...(row.cost_usd !== null && { costUsd: row.cost_usd }),
  createdAt: iso(row.created_at),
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
  transitionAt: iso(row.transition_at),
  via: row.via,
  status: row.status,
  attempts: row.attempts,
  runAfter: iso(row.run_after),
  ...(row.claimed_by !== null && { claimedBy: row.claimed_by }),
  ...(row.lease_until !== null && { leaseUntil: iso(row.lease_until) }),
  ...(row.round !== null && { round: row.round }),
  repos: typeof row.repos === 'string' ? JSON.parse(row.repos) : row.repos,
  ...(row.comment_id !== null && { commentId: row.comment_id }),
  ...(row.comment_url !== null && { commentUrl: row.comment_url }),
  ...(row.skip_reason !== null && { skipReason: row.skip_reason }),
  ...(row.error !== null && { error: row.error }),
  ...(row.model !== null && { model: row.model }),
  ...(row.cost_usd !== null && { costUsd: row.cost_usd }),
  createdAt: iso(row.created_at),
  ...(row.finished_at !== null && { finishedAt: iso(row.finished_at) }),
})

/** The Postgres `JiraQaStore`. */
export function postgresJiraQa(db: () => Promise<Db>): JiraQaStore {
  return {
    async listBoards(credentialId) {
      const { sql, t } = await db()
      const rows: BoardRow[] = credentialId
        ? await sql`
            SELECT * FROM ${t.jiraQaBoards}
            WHERE credential_id = ${credentialId}
            ORDER BY name ASC, board_id ASC`
        : await sql`SELECT * FROM ${t.jiraQaBoards} ORDER BY name ASC, board_id ASC`
      return rows.map(toBoard)
    },

    async getBoard(credentialId, boardId) {
      const { sql, t } = await db()
      const [row]: BoardRow[] = await sql`
        SELECT * FROM ${t.jiraQaBoards}
        WHERE credential_id = ${credentialId} AND board_id = ${boardId}`
      return row ? toBoard(row) : undefined
    },

    async putBoard(board) {
      const { sql, t } = await db()
      await sql`
        INSERT INTO ${t.jiraQaBoards} (
          credential_id, board_id, name, type, project_key, project_name, url,
          enabled, activated_at, testing_statuses, language, keep_english_terms,
          on_no_changes, read_qa_comments, instructions, columns_json,
          cursor_at, last_error, updated_at, updated_by
        ) VALUES (
          ${board.credentialId}, ${board.boardId}, ${board.name}, ${board.type},
          ${board.projectKey ?? null}, ${board.projectName ?? null}, ${board.url ?? null},
          ${board.enabled}, ${board.activatedAt ?? null}, ${sql.json(board.testingStatuses)},
          ${board.language ?? null}, ${board.keepEnglishTerms ?? null},
          ${board.onNoChanges}, ${board.readQaComments}, ${board.instructions ?? null},
          ${board.columns === undefined ? null : sql.json(board.columns)},
          ${board.cursorAt ?? null}, ${board.lastError ?? null},
          ${board.updatedAt}, ${board.updatedBy ?? null}
        )
        ON CONFLICT (credential_id, board_id) DO UPDATE SET
          name = EXCLUDED.name,
          type = EXCLUDED.type,
          project_key = EXCLUDED.project_key,
          project_name = EXCLUDED.project_name,
          url = EXCLUDED.url,
          enabled = EXCLUDED.enabled,
          activated_at = EXCLUDED.activated_at,
          testing_statuses = EXCLUDED.testing_statuses,
          language = EXCLUDED.language,
          keep_english_terms = EXCLUDED.keep_english_terms,
          on_no_changes = EXCLUDED.on_no_changes,
          read_qa_comments = EXCLUDED.read_qa_comments,
          instructions = EXCLUDED.instructions,
          columns_json = EXCLUDED.columns_json,
          cursor_at = EXCLUDED.cursor_at,
          last_error = EXCLUDED.last_error,
          updated_at = EXCLUDED.updated_at,
          updated_by = EXCLUDED.updated_by`
    },

    async listRounds(credentialId, issueKey) {
      const { sql, t } = await db()
      const rows: RoundRow[] = await sql`
        SELECT * FROM ${t.jiraQaRounds}
        WHERE credential_id = ${credentialId} AND issue_key = ${issueKey}
        ORDER BY round ASC`
      return rows.map(toRound)
    },

    async addRound(round) {
      const { sql, t } = await db()
      const rows = await sql`
        INSERT INTO ${t.jiraQaRounds} (
          credential_id, issue_key, round, board_id, transition_id, status,
          comment_id, comment_url, snapshots, summary, model, cost_usd, created_at
        ) VALUES (
          ${round.credentialId}, ${round.issueKey}, ${round.round}, ${round.boardId ?? null},
          ${round.transitionId}, ${round.status}, ${round.commentId}, ${round.commentUrl ?? null},
          ${sql.json(round.snapshots)}, ${sql.json(round.summary)},
          ${round.model ?? null}, ${round.costUsd ?? null}, ${round.createdAt}
        )
        ON CONFLICT DO NOTHING RETURNING 1`
      return rows.length > 0
    },

    async enqueueDelivery(input) {
      const { sql, t } = await db()
      const id = input.id ?? crypto.randomUUID()
      const [row]: DeliveryRow[] = await sql`
        INSERT INTO ${t.jiraQaDeliveries} (
          id, credential_id, board_id, issue_key, issue_title, issue_url,
          transition_id, transition_status, transition_at, via, status, attempts,
          run_after, round, repos, comment_id, comment_url, skip_reason, error,
          model, cost_usd, created_at
        ) VALUES (
          ${id}, ${input.credentialId}, ${input.boardId}, ${input.issueKey},
          ${input.issueTitle ?? null}, ${input.issueUrl ?? null},
          ${input.transitionId}, ${input.transitionStatus}, ${input.transitionAt},
          ${input.via}, 'pending', 0, ${input.runAfter}, ${input.round ?? null},
          ${sql.json(input.repos)}, ${input.commentId ?? null}, ${input.commentUrl ?? null},
          ${input.skipReason ?? null}, ${input.error ?? null},
          ${input.model ?? null}, ${input.costUsd ?? null}, ${input.createdAt}
        )
        ON CONFLICT (credential_id, issue_key, transition_id) DO NOTHING
        RETURNING *`
      return row ? toDelivery(row) : undefined
    },

    async claimDeliveries(holder, now, leaseUntil, limit = 10) {
      const { sql, t } = await db()
      const rows: DeliveryRow[] = await sql`
        WITH due AS (
          SELECT id FROM ${t.jiraQaDeliveries}
          WHERE (status = 'pending' AND run_after <= ${now})
             OR (status = 'processing' AND lease_until <= ${now})
          ORDER BY run_after ASC, created_at ASC, id ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ${t.jiraQaDeliveries} AS d
        SET status = 'processing',
            attempts = d.attempts + 1,
            claimed_by = ${holder},
            lease_until = ${leaseUntil}
        FROM due
        WHERE d.id = due.id
        RETURNING d.*`
      return rows
        .map(toDelivery)
        .toSorted(
          (a, b) =>
            a.runAfter.localeCompare(b.runAfter) ||
            a.createdAt.localeCompare(b.createdAt) ||
            a.id.localeCompare(b.id),
        )
    },

    async finishDelivery(id, patch) {
      const { sql, t } = await db()
      const [current]: DeliveryRow[] = await sql`
        SELECT * FROM ${t.jiraQaDeliveries} WHERE id = ${id}`
      if (!current) return undefined
      const repos: string[] =
        patch.repos ??
        (typeof current.repos === 'string' ? JSON.parse(current.repos) : current.repos)
      const [row]: DeliveryRow[] = await sql`
        UPDATE ${t.jiraQaDeliveries} SET
          status = ${patch.status},
          claimed_by = NULL,
          lease_until = NULL,
          finished_at = ${patch.finishedAt ?? current.finished_at},
          run_after = ${patch.runAfter ?? current.run_after},
          round = ${patch.round ?? current.round},
          repos = ${sql.json(repos)},
          comment_id = ${patch.commentId ?? current.comment_id},
          comment_url = ${patch.commentUrl ?? current.comment_url},
          skip_reason = ${patch.skipReason ?? current.skip_reason},
          error = ${patch.error ?? current.error},
          model = ${patch.model ?? current.model},
          cost_usd = ${patch.costUsd ?? current.cost_usd},
          issue_title = ${patch.issueTitle ?? current.issue_title},
          issue_url = ${patch.issueUrl ?? current.issue_url}
        WHERE id = ${id}
        RETURNING *`
      return row ? toDelivery(row) : undefined
    },

    async listDeliveries(filter = {}) {
      const { sql, t } = await db()
      const credentialId = filter.credentialId ?? null
      const boardId = filter.boardId ?? null
      const issueKey = filter.issueKey ?? null
      const status = filter.status ?? null
      const since = filter.since ?? null
      const limit = filter.limit ?? 50
      const rows: DeliveryRow[] = await sql`
        SELECT * FROM ${t.jiraQaDeliveries}
        WHERE (${credentialId}::text IS NULL OR credential_id = ${credentialId})
          AND (${boardId}::integer IS NULL OR board_id = ${boardId})
          AND (${issueKey}::text IS NULL OR issue_key = ${issueKey})
          AND (${status}::text IS NULL OR status = ${status})
          AND (${since}::timestamptz IS NULL OR created_at >= ${since})
        ORDER BY created_at DESC, id DESC
        LIMIT ${limit}`
      return rows.map(toDelivery)
    },
  }
}
