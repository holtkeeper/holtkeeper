import {
  imageType,
  resolveSecret,
  type Deployment,
  type DeploymentStatus,
  type DiffFile,
  type DiffRefs,
  type Discussion,
  type ForgeDefinition,
  type ForgeMember,
  type ForgeRole,
  type FoundCommit,
  type FoundMergeRequest,
  type GitForge,
  type Job,
  type JobRun,
  type MergeRequest,
  type MergeRequestRecord,
  type MergeRequestState,
  type NoteMark,
  type Pipeline,
  type PipelineJob,
  type PipelineStatus,
  type Repository,
  type ReviewComment,
  type ReviewOutcome,
  type Secret,
  type TreeEntry,
  type AutoMergeResult,
} from '@holtkeeper/forge'
import { z } from 'zod'

import { dayBefore, toRepositoryActivity } from './activity.ts'
import { gitlabHooks } from './hooks.ts'
import { createGitLabClient, encode, GitLabApiError, type FetchLike } from './http.ts'
import {
  imagePosition,
  invalidReason,
  parseHunks,
  renderBody,
  textPosition,
  type PositionFile,
} from './review.ts'
import { gitlabSshKeyMethods } from './ssh-keys.ts'

export interface GitLabForgeOptions {
  /** GitLab base URL, with or without a trailing slash, including the path prefix of a self-managed instance. */
  url: string
  /** Personal, project or group access token with the `api` scope (`read_api` for read-only use). */
  token: Secret
  /** `oauth` for the access token of an OAuth application. Default `private`. */
  tokenKind?: 'private' | 'oauth'
  fetch?: FetchLike
  /** Page size for paginated lists (GitLab allows 1 to 100). Default 100. */
  perPage?: number
  /** How many times a 429 answer is retried after waiting for `Retry-After` (capped at 60 s). Default 1. */
  retries?: number
}

const projectSchema = z.object({
  path_with_namespace: z.string(),
  name: z.string(),
  default_branch: z.string().nullable().optional(),
  web_url: z.string(),
  http_url_to_repo: z.string(),
  archived: z.boolean().optional(),
  last_activity_at: z.string().nullable().optional(),
})

const mergeRequestSchema = z.object({
  iid: z.number(),
  title: z.string(),
  description: z.string().nullable().optional(),
  source_branch: z.string(),
  target_branch: z.string(),
  state: z.string(),
  draft: z.boolean().optional(),
  work_in_progress: z.boolean().optional(),
  labels: z.array(z.string()).optional(),
  author: z.object({ username: z.string(), id: z.number().optional() }).nullable().optional(),
  web_url: z.string(),
})

const pipelineSchema = z.object({
  id: z.number(),
  ref: z.string(),
  sha: z.string(),
  status: z.string(),
  web_url: z.string(),
})

const jobSchema = z.object({
  id: z.number(),
  name: z.string(),
  stage: z.string(),
  status: z.string(),
  web_url: z.string(),
})

const time = z.string().nullable().optional()
const seconds = z.number().nullable().optional()

const mergeRequestRecordSchema = mergeRequestSchema.extend({
  created_at: z.string(),
  updated_at: z.string(),
  merged_at: time,
  closed_at: time,
  sha: z.string().nullable().optional(),
  merge_commit_sha: z.string().nullable().optional(),
  squash_commit_sha: z.string().nullable().optional(),
})

const globalMergeRequestSchema = mergeRequestRecordSchema.extend({
  project_id: z.number().optional(),
  references: z.object({ full: z.string().optional() }).nullish(),
})

const globalCommitSchema = z.object({
  id: z.string(),
  project_id: z.number().optional(),
  parent_ids: z.array(z.string()).nullable().optional(),
  author_name: z.string().nullable().optional(),
  author_email: z.string().nullable().optional(),
  authored_date: z.string().nullable().optional(),
  committed_date: z.string().nullable().optional(),
  title: z.string(),
  message: z.string().nullable().optional(),
  web_url: z.string().nullable().optional(),
})

const jobRunSchema = jobSchema.extend({
  created_at: z.string(),
  started_at: time,
  finished_at: time,
  duration: seconds,
  queued_duration: seconds,
  allow_failure: z.boolean().optional(),
  retried: z.boolean().optional(),
})

const pipelineJobSchema = jobSchema.extend({
  when: z.string().nullable().optional(),
  environment: z.object({ name: z.string() }).nullable().optional(),
  created_at: time,
  finished_at: time,
})

const deploymentSchema = z.object({
  id: z.number(),
  ref: z.string(),
  sha: z.string(),
  status: z.string(),
  created_at: z.string(),
  environment: z.object({ name: z.string() }).nullable().optional(),
  deployable: z.object({ finished_at: time }).nullable().optional(),
})

const environmentSchema = z.object({ name: z.string(), state: z.string().optional() })

const tagRecordSchema = z.object({
  name: z.string(),
  commit: z.object({ id: z.string(), committed_date: time, created_at: time }),
  created_at: time,
})

const ciVariableSchema = z.object({
  key: z.string(),
  value: z.string().nullable().optional(),
  variable_type: z.string().optional(),
  masked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  environment_scope: z.string().optional(),
})

const registryRepositorySchema = z.object({
  location: z.string(),
  tags: z
    .array(z.object({ name: z.string() }))
    .nullable()
    .optional(),
})

const branchRecordSchema = z.object({
  name: z.string(),
  merged: z.boolean().nullable().optional(),
  protected: z.boolean().nullable().optional(),
  default: z.boolean().nullable().optional(),
  web_url: z.string().nullable().optional(),
  commit: z.object({
    id: z.string(),
    committed_date: time,
    created_at: time,
    author_name: z.string().nullable().optional(),
    author_email: z.string().nullable().optional(),
  }),
})

const treeEntrySchema = z.object({
  id: z.string().optional(),
  path: z.string(),
  type: z.string(),
})

const mergeRequestDetailSchema = mergeRequestSchema.extend({
  sha: z.string().nullable().optional(),
  diff_refs: z
    .object({ base_sha: z.string(), start_sha: z.string(), head_sha: z.string() })
    .nullable()
    .optional(),
})

const diffSchema = z.object({
  old_path: z.string(),
  new_path: z.string(),
  diff: z.string().nullable().optional(),
  new_file: z.boolean().optional(),
  renamed_file: z.boolean().optional(),
  deleted_file: z.boolean().optional(),
  collapsed: z.boolean().optional(),
  too_large: z.boolean().optional(),
})

const versionSchema = z.object({
  id: z.number(),
  base_commit_sha: z.string(),
  start_commit_sha: z.string(),
  head_commit_sha: z.string(),
})

const versionDetailSchema = versionSchema.extend({ diffs: z.array(diffSchema) })

const compareSchema = z.object({ diffs: z.array(diffSchema) })

const nullableNumber = z.number().nullable().optional()

const noteSchema = z.object({
  id: z.union([z.number(), z.string()]),
  body: z.string(),
  author: z.object({ username: z.string(), id: z.number().optional() }).nullable().optional(),
  created_at: z.string(),
  system: z.boolean().optional(),
  resolvable: z.boolean().optional(),
  resolved: z.boolean().nullable().optional(),
  position: z
    .object({
      position_type: z.string().optional(),
      head_sha: z.string(),
      old_path: z.string().nullable().optional(),
      new_path: z.string().nullable().optional(),
      old_line: nullableNumber,
      new_line: nullableNumber,
    })
    .nullable()
    .optional(),
})

const discussionSchema = z.object({ id: z.string(), notes: z.array(noteSchema) })

const draftSchema = z.object({ id: z.number() })
const draftResponseSchema = z.union([draftSchema, z.array(draftSchema).length(1)])

const commitRecordSchema = z.object({
  id: z.string(),
  parent_ids: z.array(z.string()).nullable().optional(),
  author_name: z.string().nullable().optional(),
  author_email: z.string().nullable().optional(),
  authored_date: z.string().nullable().optional(),
  committed_date: z.string().nullable().optional(),
  title: z.string(),
  message: z.string().nullable().optional(),
  web_url: z.string().nullable().optional(),
})
const pushRuleSchema = z
  .object({
    commit_message_regex: z.string().nullable().optional(),
    commit_message_negative_regex: z.string().nullable().optional(),
    branch_name_regex: z.string().nullable().optional(),
  })
  .nullish()
const currentUserSchema = z.object({
  id: z.number().optional(),
  username: z.string(),
  name: z.string(),
  commit_email: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  avatar_url: z.string().nullable().optional(),
  web_url: z.string().nullable().optional(),
  bot: z.boolean().nullable().optional(),
})
const memberSchema = z.object({
  id: z.number(),
  username: z.string(),
  name: z.string().nullish(),
  state: z.string().nullish(),
  access_level: z.number(),
})
const fullPathSchema = z.object({ full_path: z.string() })
const projectNamespaceSchema = z.object({ namespace: fullPathSchema })
const anySchema = z.unknown()
const awardSchema = z.object({
  id: z.number(),
  name: z.string(),
  user: z.object({ username: z.string() }).nullish(),
})
const noteIdSchema = z.object({ id: z.number() })
const approvalsSchema = z.object({
  approved_by: z.array(z.object({ user: z.object({ username: z.string() }).nullish() })).nullish(),
})

const NOTE_MARKS: readonly NoteMark[] = ['seen', 'done']
const MARK_EMOJI: Record<NoteMark, string> = { seen: 'eyes', done: 'white_check_mark' }

const toRepository = (project: z.infer<typeof projectSchema>): Repository => ({
  path: project.path_with_namespace,
  name: project.name,
  defaultBranch: project.default_branch ?? '',
  webUrl: project.web_url,
  cloneUrl: project.http_url_to_repo,
  archived: project.archived ?? false,
  ...(project.last_activity_at ? { lastActivityAt: project.last_activity_at } : {}),
})

const MR_STATES: Record<string, MergeRequestState> = {
  opened: 'open',
  locked: 'open',
  merged: 'merged',
  closed: 'closed',
}

const MR_QUERY_STATES: Record<MergeRequestState, string> = {
  open: 'opened',
  merged: 'merged',
  closed: 'closed',
}

const toMergeRequest = (mr: z.infer<typeof mergeRequestSchema>): MergeRequest => ({
  id: mr.iid,
  title: mr.title,
  description: mr.description ?? '',
  sourceBranch: mr.source_branch,
  targetBranch: mr.target_branch,
  state: MR_STATES[mr.state] ?? 'closed',
  draft: mr.draft ?? mr.work_in_progress ?? false,
  labels: mr.labels ?? [],
  author: mr.author?.username ?? '',
  ...(mr.author?.id !== undefined && { authorId: String(mr.author.id) }),
  webUrl: mr.web_url,
})

const BINARY = /^(?:Binary files .* differ|GIT binary patch)$/m

const toDiffFile = (diff: z.infer<typeof diffSchema>): DiffFile => {
  const text = diff.diff ?? ''
  const file: DiffFile = {
    oldPath: diff.old_path,
    newPath: diff.new_path,
    status: diff.new_file
      ? 'added'
      : diff.deleted_file
        ? 'deleted'
        : diff.renamed_file
          ? 'renamed'
          : 'modified',
    diff: text,
  }
  if (BINARY.test(text)) file.binary = true
  if (diff.collapsed || diff.too_large) file.collapsed = true
  return file
}

const toRefs = (version: z.infer<typeof versionSchema>): DiffRefs => ({
  baseSha: version.base_commit_sha,
  startSha: version.start_commit_sha,
  headSha: version.head_commit_sha,
})

const toDiscussion = (discussion: z.infer<typeof discussionSchema>): Discussion => {
  const resolvable = discussion.notes.filter((note) => note.resolvable)
  const result: Discussion = {
    id: discussion.id,
    resolvable: resolvable.length > 0,
    resolved: resolvable.length > 0 && resolvable.every((note) => note.resolved === true),
    notes: discussion.notes.map((note) => ({
      id: note.id,
      author: note.author?.username ?? '',
      ...(note.author?.id !== undefined && { authorId: String(note.author.id) }),
      body: note.body,
      createdAt: note.created_at,
      system: note.system ?? false,
    })),
  }
  const position = discussion.notes.find((note) => note.position)?.position
  const onNew = typeof position?.new_line === 'number'
  const line = onNew ? position?.new_line : position?.old_line
  const path = onNew ? position?.new_path : (position?.old_path ?? position?.new_path)
  if (position && typeof line === 'number' && path)
    result.position = { path, line, side: onNew ? 'new' : 'old', headSha: position.head_sha }
  return result
}

const findFile = (files: DiffFile[], comment: ReviewComment): DiffFile | undefined =>
  comment.side === 'old'
    ? (files.find((f) => f.oldPath === comment.path) ??
      files.find((f) => f.newPath === comment.path))
    : (files.find((f) => f.newPath === comment.path) ??
      files.find((f) => f.oldPath === comment.path))

const toPositionFile = (file: DiffFile): PositionFile => ({
  oldPath: file.oldPath,
  newPath: file.newPath,
  hunks: file.collapsed || file.binary || !file.diff ? undefined : parseHunks(file.diff),
})

const sameRefs = (a: DiffRefs, b: DiffRefs) =>
  a.baseSha === b.baseSha && a.startSha === b.startSha && a.headSha === b.headSha

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const STATUSES: Record<string, PipelineStatus> = {
  created: 'pending',
  waiting_for_resource: 'pending',
  preparing: 'pending',
  pending: 'pending',
  scheduled: 'pending',
  running: 'running',
  success: 'success',
  failed: 'failed',
  canceling: 'canceled',
  canceled: 'canceled',
  skipped: 'skipped',
  manual: 'manual',
}

// Unknown future statuses are treated as not finished rather than failing the whole call.
const toStatus = (status: string): PipelineStatus => STATUSES[status] ?? 'pending'

const toPipeline = (pipeline: z.infer<typeof pipelineSchema>): Pipeline => ({
  id: pipeline.id,
  ref: pipeline.ref,
  sha: pipeline.sha,
  status: toStatus(pipeline.status),
  webUrl: pipeline.web_url,
})

const toJob = (job: z.infer<typeof jobSchema>): Job => ({
  id: job.id,
  name: job.name,
  stage: job.stage,
  status: toStatus(job.status),
  webUrl: job.web_url,
})

const toPipelineJob = (
  job: z.infer<typeof pipelineJobSchema>,
  pipelineId: number,
): PipelineJob => ({
  ...toJob(job),
  pipelineId,
  manual: job.status === 'manual' || job.when === 'manual',
  ...(job.environment?.name ? { environment: job.environment.name } : {}),
  ...(job.created_at ? { createdAt: job.created_at } : {}),
  ...(job.finished_at ? { finishedAt: job.finished_at } : {}),
})

const toMergeRequestRecord = (
  mr: z.infer<typeof mergeRequestRecordSchema>,
): MergeRequestRecord => ({
  ...toMergeRequest(mr),
  createdAt: mr.created_at,
  updatedAt: mr.updated_at,
  mergedAt: mr.merged_at ?? undefined,
  closedAt: mr.state === 'closed' ? (mr.closed_at ?? undefined) : undefined,
  ...(mr.sha && { headSha: mr.sha }),
  ...(mr.merge_commit_sha && { mergeCommitSha: mr.merge_commit_sha }),
  ...(mr.squash_commit_sha && { squashCommitSha: mr.squash_commit_sha }),
})

const DEPLOYMENT_STATUSES: Record<string, DeploymentStatus> = {
  created: 'pending',
  running: 'running',
  success: 'success',
  failed: 'failed',
  canceled: 'canceled',
  skipped: 'skipped',
  blocked: 'blocked',
}

const GITLAB_DEPLOYMENT_STATUS: Record<DeploymentStatus, string> = {
  pending: 'created',
  running: 'running',
  success: 'success',
  failed: 'failed',
  canceled: 'canceled',
  skipped: 'skipped',
  blocked: 'blocked',
}

const toDeployment = (deployment: z.infer<typeof deploymentSchema>): Deployment => ({
  id: deployment.id,
  environment: deployment.environment?.name ?? '',
  status: DEPLOYMENT_STATUSES[deployment.status] ?? 'pending',
  sha: deployment.sha,
  ref: deployment.ref,
  createdAt: deployment.created_at,
  finishedAt: deployment.deployable?.finished_at ?? undefined,
})

/** Attempts replaced by a later attempt of the same job; GitLab's `retried` flag wins when sent. */
function toJobRuns<J extends z.infer<typeof jobRunSchema>>(
  jobs: J[],
  pipelineOf: (job: J) => number,
): JobRun[] {
  const attempt = (job: J) => `${pipelineOf(job)}\u0000${job.name}`
  const latest = new Map<string, number>()
  for (const job of jobs) latest.set(attempt(job), Math.max(latest.get(attempt(job)) ?? 0, job.id))
  return jobs.map((job) => ({
    ...toJob(job),
    pipelineId: pipelineOf(job),
    createdAt: job.created_at,
    startedAt: job.started_at ?? undefined,
    finishedAt: job.finished_at ?? undefined,
    durationSeconds: job.duration ?? undefined,
    queuedSeconds: job.queued_duration ?? undefined,
    retried: job.retried ?? latest.get(attempt(job)) !== job.id,
    allowFailure: job.allow_failure ?? false,
  }))
}

async function take<T>(items: AsyncIterable<T>, limit: number | undefined): Promise<T[]> {
  const result: T[] = []
  if (limit !== undefined && limit <= 0) return result
  for await (const item of items) {
    result.push(item)
    if (limit !== undefined && result.length >= limit) break
  }
  return result
}

// GitLab treats these title prefixes as draft markers.
const DRAFT_PREFIX = /^\s*(?:\[draft\]|\(draft\)|draft:|draft\s+-)\s*/i

const draftTitle = (title: string, draft: boolean) => {
  const plain = title.replace(DRAFT_PREFIX, '')
  return draft ? `Draft: ${plain}` : plain
}

const isNotFound = (error: unknown): error is GitLabApiError =>
  error instanceof GitLabApiError && error.status === 404

const isDenied = (error: unknown): error is GitLabApiError =>
  error instanceof GitLabApiError && [401, 403, 404].includes(error.status)

const project = (repo: string) => `projects/${encode(repo)}`

const ACCESS_LEVELS: Record<ForgeRole, number> = {
  guest: 10,
  reporter: 20,
  developer: 30,
  maintainer: 40,
  owner: 50,
}

const roleOf = (level: number): ForgeRole =>
  level >= 50
    ? 'owner'
    : level >= 40
      ? 'maintainer'
      : level >= 30
        ? 'developer'
        : level >= 20
          ? 'reporter'
          : 'guest'

const mrPath = (repo: string, id: number) => `${project(repo)}/merge_requests/${id}`

const awardsPath = (repo: string, id: number, noteId: number | string) =>
  `${mrPath(repo, id)}/notes/${encode(String(noteId))}/award_emoji`

const withoutUndefined = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined))

function createGitLabForge(options: GitLabForgeOptions): GitForge {
  const perPage = options.perPage ?? 100
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > 100)
    throw new Error('perPage must be an integer from 1 to 100')
  const client = createGitLabClient({
    url: options.url,
    token: resolveSecret(options.token),
    bearer: options.tokenKind === 'oauth',
    fetch: options.fetch ?? fetch,
    retries: options.retries ?? 1,
    perPage,
  })

  const pageSize = (limit: number | undefined) =>
    limit === undefined ? perPage : Math.max(1, Math.min(perPage, limit))

  let ownUsername: Promise<string> | undefined
  /** Awards of the token's own account on a note. */
  const ownAwards = async (repo: string, id: number, noteId: number | string) => {
    ownUsername ??= client.json('GET', 'user', currentUserSchema).then((user) => user.username)
    const username = await ownUsername.catch((error: unknown) => {
      ownUsername = undefined
      throw error
    })
    const awards = await take(client.paginate(awardsPath(repo, id, noteId), awardSchema), undefined)
    return awards.filter((award) => award.user?.username === username)
  }

  const fetchMergeRequest = async (repo: string, id: number) =>
    client.json('GET', `${project(repo)}/merge_requests/${id}`, mergeRequestDetailSchema)

  const listVersions = async (repo: string, id: number) =>
    (
      await take(client.paginate(`${mrPath(repo, id)}/versions`, versionSchema), undefined)
    ).toSorted((a, b) => b.id - a.id)

  const versionDiff = async (repo: string, id: number, versionId: number) => {
    const version = await client.json(
      'GET',
      `${mrPath(repo, id)}/versions/${versionId}`,
      versionDetailSchema,
    )
    return { refs: toRefs(version), files: version.diffs.map(toDiffFile) }
  }

  const latestDiff = async (repo: string, id: number) => {
    const latest = (await listVersions(repo, id))[0]
    if (latest) return versionDiff(repo, id, latest.id)
    // A merge request gets its first version asynchronously; until then use diff_refs and /diffs.
    const mr = await fetchMergeRequest(repo, id)
    if (!mr.diff_refs) throw new Error(`GitLab merge request ${id} has no diff yet`)
    const files = await take(client.paginate(`${mrPath(repo, id)}/diffs`, diffSchema), undefined)
    return {
      refs: {
        baseSha: mr.diff_refs.base_sha,
        startSha: mr.diff_refs.start_sha,
        headSha: mr.diff_refs.head_sha,
      },
      files: files.map(toDiffFile),
    }
  }

  const diffFor = async (repo: string, id: number, refs: DiffRefs) => {
    const versions = await listVersions(repo, id)
    const match = versions.find((version) => sameRefs(toRefs(version), refs)) ?? versions[0]
    if (match) return (await versionDiff(repo, id, match.id)).files
    return (await latestDiff(repo, id)).files
  }

  const createDraft = async (repo: string, id: number, body: Record<string, unknown>) => {
    const draft = await client.json(
      'POST',
      `${mrPath(repo, id)}/draft_notes`,
      draftResponseSchema,
      { body },
    )
    return Array.isArray(draft) ? (draft[0]?.id ?? 0) : draft.id
  }

  async function rawFile(repo: string, file: string, ref: string | undefined) {
    const path = `${project(repo)}/repository/files/${encode(file)}/raw`
    try {
      return await client.text('GET', path, { query: { ref } })
    } catch (error) {
      if (isNotFound(error) && !/project not found/i.test(error.message)) return undefined
      throw error
    }
  }

  return {
    ...gitlabSshKeyMethods(client),
    ...gitlabHooks(client),
    kind: 'gitlab',
    imageComments: true,

    async *listRepositories(namespace) {
      const query = { include_subgroups: true, with_shared: false, order_by: 'id', sort: 'asc' }
      const groupProjects = client.paginate(
        `groups/${encode(namespace)}/projects`,
        projectSchema,
        query,
      )
      const iterator = groupProjects[Symbol.asyncIterator]()
      let first: IteratorResult<z.infer<typeof projectSchema>>
      try {
        first = await iterator.next()
      } catch (error) {
        if (!isNotFound(error)) throw error
        // Not a group: fall back to a user namespace.
        const userQuery = { order_by: 'id', sort: 'asc' }
        const userProjects = `users/${encode(namespace)}/projects`
        for await (const p of client.paginate(userProjects, projectSchema, userQuery))
          yield toRepository(p)
        return
      }
      for (let item = first; !item.done; item = await iterator.next())
        yield toRepository(item.value)
    },

    async listMemberRepositories(query = {}) {
      const projects = client.paginate('projects', projectSchema, {
        membership: true,
        archived: false,
        order_by: 'last_activity_at',
        sort: 'desc',
        ...(query.minRole && { min_access_level: ACCESS_LEVELS[query.minRole] }),
        ...(query.lastActivityAfter && { last_activity_after: query.lastActivityAfter }),
        ...(query.search?.trim() && { search: query.search.trim(), search_namespaces: true }),
      })
      return (await take(projects, query.limit ?? 50)).map(toRepository)
    },

    async listRepositoryMembers(repo) {
      const members: ForgeMember[] = []
      for await (const member of client.paginate(`${project(repo)}/members/all`, memberSchema)) {
        if (member.state !== 'active') continue
        members.push({
          id: String(member.id),
          username: member.username,
          name: member.name || member.username,
          level: member.access_level,
          state: 'active',
        })
      }
      return members
    },

    async memberAccess(repo, userId) {
      try {
        const member = await client.json(
          'GET',
          `${project(repo)}/members/all/${encode(userId)}`,
          memberSchema,
        )
        return member.state === 'active' ? { role: roleOf(member.access_level) } : undefined
      } catch (error) {
        if (isNotFound(error)) return undefined
        throw error
      }
    },

    async grantAccess(repo, userId, role) {
      const level = ACCESS_LEVELS[role]
      try {
        await client.json('POST', `${project(repo)}/members`, anySchema, {
          body: { user_id: Number(userId), access_level: level },
        })
      } catch (error) {
        if (!(error instanceof GitLabApiError) || error.status !== 409) throw error
        const path = `${project(repo)}/members/${encode(userId)}`
        const member = await client.json('GET', path, z.object({ access_level: z.number() }))
        if (member.access_level < level)
          await client.json('PUT', path, anySchema, { body: { access_level: level } })
      }
    },

    async *listRepositoryActivity(repo, query) {
      const events = client.paginate(`${project(repo)}/events`, anySchema, {
        after: dayBefore(query.sinceDay),
        sort: 'asc',
      })
      for await (const raw of events) {
        const activity = toRepositoryActivity(raw)
        if (activity && activity.at.slice(0, 10) >= query.sinceDay) yield activity
      }
    },

    async getCurrentUser() {
      const serviceAccountsPage = async () => {
        try {
          const [group] = await client.json('GET', 'groups', z.array(fullPathSchema), {
            query: { min_access_level: 10, per_page: 1 },
          })
          const [membership] = group
            ? []
            : await client.json('GET', 'projects', z.array(projectNamespaceSchema), {
                query: { membership: true, simple: true, per_page: 1 },
              })
          const top = (group?.full_path ?? membership?.namespace.full_path)?.split('/')[0]
          return top
            ? {
                manageUrl: `${options.url.replace(/\/+$/, '')}/groups/${top}/-/settings/service_accounts`,
              }
            : {}
        } catch {
          return {}
        }
      }
      const user = await client.json('GET', 'user', currentUserSchema)
      const email = user.commit_email || user.email
      return {
        ...(user.id !== undefined && { id: String(user.id) }),
        username: user.username,
        name: user.name,
        ...(email ? { email } : {}),
        ...(user.avatar_url ? { avatarUrl: user.avatar_url } : {}),
        ...(user.web_url ? { webUrl: user.web_url } : {}),
        ...(user.bot && (await serviceAccountsPage())),
      }
    },

    async setCurrentUserAvatar(file) {
      const form = new FormData()
      form.append(
        'avatar',
        new Blob([new Uint8Array(file.bytes)], { type: file.contentType }),
        file.filename,
      )
      await client.json('PUT', 'user/avatar', anySchema, { body: form })
    },

    async getRepository(repo) {
      return toRepository(await client.json('GET', project(repo), projectSchema))
    },

    async getRepositoryAvatar(repo) {
      const segments = repo.split('/')
      const candidates = [
        project(repo),
        ...segments
          .slice(0, -1)
          .map(
            (_, index) =>
              `groups/${encode(segments.slice(0, segments.length - 1 - index).join('/'))}`,
          ),
      ]
      for (const path of candidates) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- the nearest avatar wins, so one after another
          const data = await client.bytes('GET', `${path}/avatar`)
          const contentType = imageType(data)
          if (contentType) return { data, contentType }
        } catch (error) {
          if (!isNotFound(error)) throw error
        }
      }
      return undefined
    },

    async readFile(repo, file, ref) {
      return rawFile(repo, file, ref)
    },

    async listFiles(repo, listOptions = {}) {
      const limit = listOptions.limit ?? 10_000
      const entries = client.paginate(`${project(repo)}/repository/tree`, treeEntrySchema, {
        path: listOptions.path,
        ref: listOptions.ref,
        recursive: listOptions.recursive ?? false,
        pagination: 'keyset',
        per_page: pageSize(limit),
      })
      const result: TreeEntry[] = []
      if (limit <= 0) return result
      try {
        for await (const entry of entries) {
          if (entry.type !== 'tree' && entry.type !== 'blob') continue
          result.push({
            path: entry.path,
            type: entry.type === 'tree' ? 'dir' : 'file',
            ...(entry.type === 'blob' && entry.id ? { sha: entry.id } : {}),
          })
          if (result.length >= limit) break
        }
      } catch (error) {
        if (isNotFound(error) && !/project not found/i.test(error.message)) return []
        throw error
      }
      return result
    },

    async findMergeRequest(repo, query) {
      const list = await client.json(
        'GET',
        `${project(repo)}/merge_requests`,
        z.array(mergeRequestSchema),
        {
          query: {
            source_branch: query.sourceBranch,
            target_branch: query.targetBranch,
            state: query.state ? MR_QUERY_STATES[query.state] : undefined,
            order_by: 'created_at',
            sort: 'desc',
            per_page: 1,
          },
        },
      )
      const mr = list[0]
      return mr ? toMergeRequest(mr) : undefined
    },

    async updateMergeRequest(repo, id, input) {
      let title = input.title
      if (input.draft !== undefined || title !== undefined) {
        const current =
          title === undefined || input.draft === undefined
            ? toMergeRequest(await fetchMergeRequest(repo, id))
            : undefined
        title = draftTitle(title ?? current?.title ?? '', input.draft ?? current?.draft ?? false)
      }
      const body = withoutUndefined({
        title,
        description: input.description,
        labels: input.labels?.join(','),
        target_branch: input.targetBranch,
        state_event:
          input.state === undefined ? undefined : input.state === 'closed' ? 'close' : 'reopen',
      })
      if (Object.keys(body).length === 0) return toMergeRequest(await fetchMergeRequest(repo, id))
      const mr = await client.json(
        'PUT',
        `${project(repo)}/merge_requests/${id}`,
        mergeRequestSchema,
        { body },
      )
      return toMergeRequest(mr)
    },

    async commentOnMergeRequest(repo, id, body) {
      await client.json('POST', `${project(repo)}/merge_requests/${id}/notes`, anySchema, {
        body: { body },
      })
    },

    async listPipelines(repo, query) {
      const pipelines = await client.json(
        'GET',
        `${project(repo)}/pipelines`,
        z.array(pipelineSchema),
        {
          query: {
            ref: query.ref,
            sha: query.sha,
            updated_after: query.updatedAfter,
            per_page: perPage,
          },
        },
      )
      return pipelines.map(toPipeline)
    },

    async listJobs(repo, pipelineId) {
      const jobs: Job[] = []
      for await (const job of client.paginate(
        `${project(repo)}/pipelines/${pipelineId}/jobs`,
        jobSchema,
      ))
        jobs.push(toJob(job))
      return jobs
    },

    async listMergeRequests(repo, query = {}) {
      const state = query.state && query.state !== 'all' ? MR_QUERY_STATES[query.state] : 'all'
      const list = client.paginate(`${project(repo)}/merge_requests`, mergeRequestRecordSchema, {
        state,
        updated_after: query.updatedAfter,
        target_branch: query.targetBranch,
        order_by: 'updated_at',
        sort: 'desc',
        per_page: pageSize(query.limit),
      })
      return (await take(list, query.limit)).map(toMergeRequestRecord)
    },

    async listJobRuns(repo, pipelineId) {
      const list = client.paginate(`${project(repo)}/pipelines/${pipelineId}/jobs`, jobRunSchema, {
        include_retried: true,
      })
      return toJobRuns(await take(list, undefined), () => pipelineId)
    },

    async listDeployments(repo, query = {}) {
      const list = client.paginate(`${project(repo)}/deployments`, deploymentSchema, {
        environment: query.environment,
        status: query.status ? GITLAB_DEPLOYMENT_STATUS[query.status] : undefined,
        // GitLab answers 400 when updated_after comes without order_by=updated_at.
        updated_after: query.after,
        order_by: query.after ? 'updated_at' : 'id',
        sort: 'desc',
        per_page: pageSize(query.limit),
      })
      return (await take(list, query.limit)).map(toDeployment)
    },

    async listEnvironments(repo, query = {}) {
      const list = client.paginate(`${project(repo)}/environments`, environmentSchema, {
        states: 'available',
        per_page: pageSize(query.limit ?? 100),
      })
      return (await take(list, query.limit ?? 100)).map((environment) => ({
        name: environment.name,
        state:
          environment.state === 'stopping' || environment.state === 'stopped'
            ? environment.state
            : 'available',
      }))
    },

    async listPipelineJobs(repo, query = {}) {
      let pipeline: z.infer<typeof pipelineSchema>
      try {
        pipeline = await client.json('GET', `${project(repo)}/pipelines/latest`, pipelineSchema, {
          query: { ref: query.ref },
        })
      } catch (error) {
        if (isNotFound(error)) return []
        throw error
      }
      const list = client.paginate(
        `${project(repo)}/pipelines/${pipeline.id}/jobs`,
        pipelineJobSchema,
        { per_page: perPage },
      )
      return (await take(list, undefined))
        .toSorted((a, b) => a.id - b.id)
        .slice(0, query.limit)
        .map((job) => toPipelineJob(job, pipeline.id))
    },

    async listTags(repo, query = {}) {
      const list = client.paginate(`${project(repo)}/repository/tags`, tagRecordSchema, {
        order_by: 'updated',
        sort: 'desc',
        per_page: pageSize(query.limit),
      })
      return (await take(list, query.limit)).map((tag) => ({
        name: tag.name,
        sha: tag.commit.id,
        committedAt: tag.commit.committed_date ?? tag.commit.created_at ?? tag.created_at ?? '',
        createdAt: tag.created_at ?? undefined,
      }))
    },

    async listBranches(repo, query = {}) {
      const list = client.paginate(`${project(repo)}/repository/branches`, branchRecordSchema, {
        ...(query.search?.trim() && { search: query.search.trim() }),
        per_page: pageSize(query.limit),
      })
      return (await take(list, query.limit)).map((branch) => ({
        name: branch.name,
        sha: branch.commit.id,
        committedAt: branch.commit.committed_date ?? branch.commit.created_at ?? '',
        ...(branch.commit.author_name ? { authorName: branch.commit.author_name } : {}),
        ...(branch.commit.author_email ? { authorEmail: branch.commit.author_email } : {}),
        merged: branch.merged ?? false,
        protected: branch.protected ?? false,
        default: branch.default ?? false,
        ...(branch.web_url ? { webUrl: branch.web_url } : {}),
      }))
    },

    async searchMergeRequests(query) {
      const text = query.search.trim()
      if (!text) return []
      const limit = query.limit ?? 100
      const state = query.state && query.state !== 'all' ? MR_QUERY_STATES[query.state] : 'all'
      const baseRoot = `${options.url.replace(/\/+$/u, '')}/`
      const projectPaths = new Map<number, string>()
      const resolveProjectPath = async (
        projectId: number | undefined,
        webUrl: string,
        fullRef?: string,
      ): Promise<string | undefined> => {
        if (fullRef) {
          const bang = fullRef.lastIndexOf('!')
          if (bang > 0) return fullRef.slice(0, bang)
        }
        if (webUrl.startsWith(baseRoot)) {
          const rel = webUrl.slice(baseRoot.length)
          const marker = rel.indexOf('/-/merge_requests/')
          if (marker > 0) return rel.slice(0, marker)
        }
        if (projectId === undefined) return undefined
        const cached = projectPaths.get(projectId)
        if (cached) return cached
        try {
          const p = await client.json('GET', `projects/${projectId}`, projectSchema)
          projectPaths.set(projectId, p.path_with_namespace)
          return p.path_with_namespace
        } catch {
          return undefined
        }
      }
      const list = client.paginate('merge_requests', globalMergeRequestSchema, {
        scope: 'all',
        search: text,
        state,
        updated_after: query.updatedAfter,
        order_by: 'updated_at',
        sort: 'desc',
        per_page: pageSize(limit),
      })
      const raw = await take(list, limit)
      const found: FoundMergeRequest[] = []
      for (const item of raw) {
        // oxlint-disable-next-line no-await-in-loop -- fallback project lookup is cached per project_id
        const repo = await resolveProjectPath(item.project_id, item.web_url, item.references?.full)
        if (repo) found.push({ ...toMergeRequestRecord(item), repo })
      }
      return found
    },

    async searchCommits(query) {
      const text = query.search.trim()
      if (!text) return []
      const limit = query.limit ?? 100
      const baseRoot = `${options.url.replace(/\/+$/u, '')}/`
      const projectPaths = new Map<number, string>()
      const resolveCommitRepo = async (
        projectId: number | undefined,
        webUrl: string | null | undefined,
      ): Promise<string | undefined> => {
        if (webUrl?.startsWith(baseRoot)) {
          const rel = webUrl.slice(baseRoot.length)
          const marker = rel.indexOf('/-/commit/')
          if (marker > 0) return rel.slice(0, marker)
        }
        if (projectId === undefined) return undefined
        const cached = projectPaths.get(projectId)
        if (cached) return cached
        try {
          const p = await client.json('GET', `projects/${projectId}`, projectSchema)
          projectPaths.set(projectId, p.path_with_namespace)
          return p.path_with_namespace
        } catch {
          return undefined
        }
      }
      try {
        const list = client.paginate('search', globalCommitSchema, {
          scope: 'commits',
          search: text,
          per_page: pageSize(limit),
        })
        const raw = await take(list, limit)
        const found: FoundCommit[] = []
        for (const commit of raw) {
          // oxlint-disable-next-line no-await-in-loop -- fallback project lookup is cached per project_id
          const repo = await resolveCommitRepo(commit.project_id, commit.web_url)
          if (!repo) continue
          found.push({
            repo,
            sha: commit.id,
            parents: commit.parent_ids ?? [],
            authorName: commit.author_name ?? '',
            authorEmail: commit.author_email ?? '',
            authoredAt: commit.authored_date ?? commit.committed_date ?? '',
            title: commit.title,
            message: commit.message ?? commit.title,
            ...(commit.web_url ? { webUrl: commit.web_url } : {}),
          })
        }
        return found
      } catch (error) {
        if (
          error instanceof GitLabApiError &&
          (error.status === 400 ||
            error.status === 403 ||
            error.status === 404 ||
            error.status === 501)
        ) {
          return []
        }
        throw error
      }
    },

    async listCommits(repo, query) {
      const list = client.paginate(`${project(repo)}/repository/commits`, commitRecordSchema, {
        ref_name: query.since ? `${query.since}..${query.ref}` : query.ref,
        since: query.after,
        per_page: pageSize(query.limit),
      })
      return (await take(list, query.limit)).map((commit) => ({
        sha: commit.id,
        parents: commit.parent_ids ?? [],
        authorName: commit.author_name ?? '',
        authorEmail: commit.author_email ?? '',
        authoredAt: commit.authored_date ?? commit.committed_date ?? '',
        title: commit.title,
        message: commit.message ?? commit.title,
        ...(commit.web_url ? { webUrl: commit.web_url } : {}),
      }))
    },

    async listMergeRequestCommits(repo, id) {
      const list = client.paginate(
        `${project(repo)}/merge_requests/${id}/commits`,
        z.object({ id: z.string() }),
        { per_page: 100 },
      )
      return (await take(list, undefined)).map((commit) => commit.id)
    },

    async headCommit(repo) {
      const [head] = await client.json(
        'GET',
        `${project(repo)}/repository/commits`,
        z.array(z.object({ id: z.string() })),
        { query: { per_page: 1 } },
      )
      return head?.id
    },

    async getPushRules(repo) {
      let rule: z.infer<typeof pushRuleSchema>
      try {
        rule = await client.json('GET', `${project(repo)}/push_rule`, pushRuleSchema)
      } catch (error) {
        if (error instanceof GitLabApiError && error.status === 404) return { status: 'none' }
        if (isDenied(error)) return { status: 'denied' }
        throw error
      }
      if (!rule) return { status: 'none' }
      const rules = {
        ...(rule.commit_message_regex ? { commitMessage: rule.commit_message_regex } : {}),
        ...(rule.commit_message_negative_regex
          ? { commitMessageNegative: rule.commit_message_negative_regex }
          : {}),
        ...(rule.branch_name_regex ? { branchName: rule.branch_name_regex } : {}),
      }
      return { status: 'read', rules }
    },

    fileWebUrl(repo, path, ref, line) {
      const file = path
        .split('/')
        .filter((part) => part !== '..')
        .map(encodeURIComponent)
        .join('/')
      const base = `${options.url.replace(/\/+$/, '')}/${repo}/-/blob/${encodeURIComponent(ref)}/${file}`
      return line ? `${base}#L${line}` : base
    },

    repoWebUrl(repo) {
      return `${options.url.replace(/\/+$/, '')}/${repo}`
    },

    treeWebUrl(repo, path, ref) {
      const folder = path
        .split('/')
        .filter((part) => part && part !== '.' && part !== '..')
        .map(encodeURIComponent)
        .join('/')
      const base = `${options.url.replace(/\/+$/, '')}/${repo}/-/tree/${encodeURIComponent(ref)}`
      return folder ? `${base}/${folder}` : base
    },

    fileEditUrl(repo, path, ref) {
      const file = path.split('/').map(encodeURIComponent).join('/')
      return `${options.url.replace(/\/+$/, '')}/${repo}/-/edit/${encodeURIComponent(ref)}/${file}`
    },

    async listCiVariables(scope) {
      const base = scope.kind === 'repo' ? project(scope.path) : `groups/${encode(scope.path)}`
      try {
        const list = await take(client.paginate(`${base}/variables`, ciVariableSchema), undefined)
        return list.flatMap((variable) =>
          variable.masked ||
          variable.hidden ||
          variable.variable_type === 'file' ||
          typeof variable.value !== 'string'
            ? []
            : [
                {
                  key: variable.key,
                  value: variable.value,
                  environmentScope: variable.environment_scope ?? '*',
                },
              ],
        )
      } catch (error) {
        if (isDenied(error)) return undefined
        throw error
      }
    },

    npmRegistry: (repo) =>
      `${options.url.replace(/\/+$/, '')}/api/v4/${project(repo)}/packages/npm/`,

    async listImageTags(image) {
      const segments = image.split('/').slice(1)
      // The project is some prefix of the image path; the longest one that has the image wins.
      for (let length = segments.length; length >= 2; length--) {
        const path = segments.slice(0, length).join('/')
        try {
          // oxlint-disable-next-line no-await-in-loop -- the longest matching project wins
          const repositories = await take(
            client.paginate(`${project(path)}/registry/repositories`, registryRepositorySchema, {
              tags: true,
            }),
            undefined,
          )
          const found = repositories.find((repository) => repository.location === image)
          if (found) return (found.tags ?? []).map((tag) => tag.name)
        } catch (error) {
          if (!isDenied(error)) throw error
        }
      }
      return undefined
    },

    async getMergeRequest(repo, id) {
      const mr = await fetchMergeRequest(repo, id)
      return { ...toMergeRequest(mr), headSha: mr.sha ?? mr.diff_refs?.head_sha ?? '' }
    },

    async getMergeRequestDiff(repo, id) {
      return latestDiff(repo, id)
    },

    async compareCommits(repo, from, to) {
      const compare = await client.json(
        'GET',
        `${project(repo)}/repository/compare`,
        compareSchema,
        {
          query: { from, to, straight: true },
        },
      )
      return compare.diffs.map(toDiffFile)
    },

    async listDiscussions(repo, id) {
      const list = client.paginate(`${mrPath(repo, id)}/discussions`, discussionSchema)
      return (await take(list, undefined)).map(toDiscussion)
    },

    async listApprovals(repo, id) {
      const approvals = await client.json('GET', `${mrPath(repo, id)}/approvals`, approvalsSchema)
      return (approvals.approved_by ?? []).flatMap((entry) =>
        entry.user ? [entry.user.username] : [],
      )
    },

    async approveMergeRequest(repo, id, approval) {
      try {
        await client.json('POST', `${mrPath(repo, id)}/approve`, anySchema, {
          body: withoutUndefined({ sha: approval?.sha }),
        })
      } catch (error) {
        if (!(error instanceof GitLabApiError) || error.status !== 401) throw error
        ownUsername ??= client.json('GET', 'user', currentUserSchema).then((user) => user.username)
        const [self, approvals] = await Promise.all([
          ownUsername,
          client.json('GET', `${mrPath(repo, id)}/approvals`, approvalsSchema),
        ])
        if (!(approvals.approved_by ?? []).some((entry) => entry.user?.username === self))
          throw error
      }
    },

    async unapproveMergeRequest(repo, id) {
      try {
        await client.json('POST', `${mrPath(repo, id)}/unapprove`, anySchema)
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
    },

    async listNoteReactions(repo, id, noteId) {
      const list = client.paginate(awardsPath(repo, id, noteId), awardSchema)
      return (await take(list, undefined)).map((award) => ({
        name: award.name,
        user: award.user?.username ?? '',
      }))
    },

    async noteMarks(repo, id, noteId) {
      const own = await ownAwards(repo, id, noteId)
      return NOTE_MARKS.filter((mark) => own.some((award) => award.name === MARK_EMOJI[mark]))
    },

    async addNoteMark(repo, id, noteId, mark) {
      if ((await ownAwards(repo, id, noteId)).some((award) => award.name === MARK_EMOJI[mark]))
        return
      await client.json('POST', awardsPath(repo, id, noteId), anySchema, {
        body: { name: MARK_EMOJI[mark] },
      })
    },

    async removeNoteMark(repo, id, noteId, mark) {
      const own = await ownAwards(repo, id, noteId)
      for (const award of own.filter((item) => item.name === MARK_EMOJI[mark]))
        // oxlint-disable-next-line no-await-in-loop -- at most one award of a name per account
        await client.text('DELETE', `${awardsPath(repo, id, noteId)}/${award.id}`)
    },

    async submitReview(repo, id, review): Promise<ReviewOutcome> {
      if (review.event === 'approve')
        await client.json('POST', `${mrPath(repo, id)}/approve`, anySchema, {
          body: { sha: review.refs.headSha },
        })

      const failed: ReviewOutcome['failed'] = []
      const valid = review.comments.filter((comment) => {
        const reason = invalidReason(comment)
        if (reason) failed.push({ comment, error: reason })
        return !reason
      })
      const files = valid.length > 0 ? await diffFor(repo, id, review.refs) : []

      const summary = review.summary
        ? await createDraft(repo, id, { note: review.summary })
        : undefined
      const drafts: { id: number; comment: ReviewComment }[] = []
      for (const comment of valid) {
        const file = findFile(files, comment)
        if (!file) {
          failed.push({ comment, error: `${comment.path} is not part of the merge request diff` })
          continue
        }
        try {
          const position = comment.image
            ? imagePosition(review.refs, toPositionFile(file), comment.image)
            : textPosition(review.refs, toPositionFile(file), comment)
          drafts.push({
            // oxlint-disable-next-line no-await-in-loop
            id: await createDraft(repo, id, { note: renderBody(comment), position }),
            comment,
          })
        } catch (error) {
          if (!(error instanceof GitLabApiError)) throw error
          failed.push({ comment, error: error.message })
        }
      }

      const reviewerState = review.event === 'request_changes' ? 'requested_changes' : undefined
      const publishAll = () =>
        client.json('POST', `${mrPath(repo, id)}/draft_notes/bulk_publish`, anySchema, {
          body: withoutUndefined({ reviewer_state: reviewerState }),
        })
      if (summary === undefined && drafts.length === 0) {
        if (reviewerState) await publishAll()
        return { posted: 0, failed }
      }
      try {
        await publishAll()
        return { posted: drafts.length, failed }
      } catch (error) {
        if (!(error instanceof GitLabApiError)) throw error
      }

      const publish = (draftId: number) =>
        client.text('PUT', `${mrPath(repo, id)}/draft_notes/${draftId}/publish`)
      let posted = 0
      for (const draft of drafts) {
        try {
          // oxlint-disable-next-line no-await-in-loop
          await publish(draft.id)
          posted++
        } catch (error) {
          if (!(error instanceof GitLabApiError)) throw error
          if (error.status === 404) {
            posted++
            continue
          }
          let message = error.message
          try {
            // oxlint-disable-next-line no-await-in-loop
            await client.text('DELETE', `${mrPath(repo, id)}/draft_notes/${draft.id}`)
          } catch (deleteError) {
            message += `; deleting the draft failed: ${errorMessage(deleteError)}`
          }
          failed.push({ comment: draft.comment, error: message })
        }
      }
      if (summary !== undefined) {
        try {
          await publish(summary)
        } catch (error) {
          if (!(error instanceof GitLabApiError && error.status === 404)) throw error
        }
      }
      if (reviewerState) {
        try {
          await publishAll()
        } catch {
          // Best effort: with nothing left to publish, older GitLab versions reject the call.
        }
      }
      return { posted, failed }
    },

    async replyToDiscussion(repo, id, discussionId, body) {
      await client.json(
        'POST',
        `${mrPath(repo, id)}/discussions/${encode(discussionId)}/notes`,
        anySchema,
        { body: { body } },
      )
    },

    async postMergeRequestNote(repo, id, body, where) {
      if (where?.discussionId) {
        const note = await client.json(
          'POST',
          `${mrPath(repo, id)}/discussions/${encode(where.discussionId)}/notes`,
          noteIdSchema,
          { body: { body } },
        )
        return { noteId: note.id, discussionId: where.discussionId }
      }
      const note = await client.json('POST', `${mrPath(repo, id)}/notes`, noteIdSchema, {
        body: { body },
      })
      return { noteId: note.id }
    },

    async updateMergeRequestNote(repo, id, noteId, body) {
      await client.json('PUT', `${mrPath(repo, id)}/notes/${noteId}`, anySchema, {
        body: { body },
      })
    },

    async deleteMergeRequestNote(repo, id, noteId) {
      try {
        await client.text('DELETE', `${mrPath(repo, id)}/notes/${noteId}`)
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
    },

    async resolveDiscussion(repo, id, discussionId, resolved) {
      await client.json(
        'PUT',
        `${mrPath(repo, id)}/discussions/${encode(discussionId)}`,
        anySchema,
        {
          query: { resolved },
        },
      )
    },

    async createMergeRequest(repo, input) {
      const mr = await client.json(
        'POST',
        `${project(repo)}/merge_requests`,
        mergeRequestDetailSchema,
        {
          body: {
            source_branch: input.sourceBranch,
            target_branch: input.targetBranch,
            title: input.title,
            ...(input.description !== undefined ? { description: input.description } : {}),
            squash: input.squash ?? false,
            remove_source_branch: input.removeSourceBranch ?? false,
            ...(input.labels?.length ? { labels: input.labels.join(',') } : {}),
          },
        },
      )
      const headSha = mr.sha ?? mr.diff_refs?.head_sha ?? undefined
      return { ...toMergeRequest(mr), ...(headSha ? { headSha } : {}) }
    },

    async setMergeRequestAutoMerge(repo, id, mergeOptions): Promise<AutoMergeResult> {
      const collectMergeBlockers = async (
        existingProbe?: z.infer<typeof mergeStatusProbeSchema>,
      ): Promise<string[]> => {
        const [probe, approvals] = await Promise.all([
          existingProbe !== undefined
            ? Promise.resolve(existingProbe)
            : client.json('GET', mrPath(repo, id), mergeStatusProbeSchema).catch(() => undefined),
          client
            .json('GET', `${mrPath(repo, id)}/approvals`, approvalStateSchema)
            .catch(() => undefined),
        ])
        const detail = probe?.detailed_merge_status ?? probe?.merge_status
        const blockers: string[] = []
        if ((approvals?.approvals_left ?? 0) > 0) {
          const left = approvals!.approvals_left!
          blockers.push(`needs ${left} approval${left === 1 ? '' : 's'} from a developer`)
        } else if (detail === 'not_approved') {
          blockers.push('needs approval from a developer')
        }
        if (
          probe?.blocking_discussions_resolved === false ||
          detail === 'discussions_not_resolved'
        ) {
          blockers.push('unresolved discussions must be resolved')
        }
        if (probe?.has_conflicts === true || detail === 'conflict') {
          blockers.push('merge conflicts must be resolved')
        }
        if (probe?.draft === true || detail === 'draft_status') {
          blockers.push('MR is marked as Draft')
        }
        if (detail === 'requested_changes') {
          blockers.push('changes were requested on the MR')
        }
        if (detail === 'need_rebase') {
          blockers.push('branch needs rebase')
        }
        if (detail === 'blocked_status') {
          blockers.push('blocked by another merge request')
        }
        if (detail === 'jira_association_missing') {
          blockers.push('missing Jira issue reference')
        }
        if (detail === 'external_status_checks') {
          blockers.push('external status checks have not passed')
        }
        return [...new Set(blockers)]
      }

      try {
        const res = await client.json('PUT', `${mrPath(repo, id)}/merge`, mergeActionSchema, {
          body: {
            merge_when_pipeline_succeeds: true,
            squash: mergeOptions?.squash ?? false,
            ...(mergeOptions?.sha ? { sha: mergeOptions.sha } : {}),
          },
        })
        if (res.state === 'merged') return { state: 'merged' }
        const blockers = await collectMergeBlockers()
        return {
          state: 'auto-merge-armed',
          ...(blockers.length ? { blockers } : {}),
        }
      } catch (error) {
        if (!(error instanceof GitLabApiError)) throw error
        const status = error.status
        if (status === 405 || status === 406 || status === 422 || status === 409) {
          const probe = await client
            .json('GET', mrPath(repo, id), mergeStatusProbeSchema)
            .catch(() => undefined)
          if (probe?.state === 'merged') return { state: 'merged' }
          const pipeStatus = probe?.head_pipeline?.status ?? probe?.pipeline?.status
          const detail = probe?.detailed_merge_status ?? probe?.merge_status
          const blockers = await collectMergeBlockers(probe)
          if (detail && NON_PIPELINE_BLOCKER_DETAILS.has(detail)) {
            return {
              state: 'blocked',
              reason: blockers.join('; ') || detail,
              ...(blockers.length ? { blockers } : {}),
            }
          }
          if (
            pipeStatus === 'running' ||
            pipeStatus === 'pending' ||
            pipeStatus === 'created' ||
            pipeStatus === 'preparing' ||
            detail === 'checking' ||
            detail === 'ci_must_pass' ||
            detail === 'preparing' ||
            isPipelinePendingError(error.message, status)
          ) {
            return {
              state: 'pending-pipeline',
              reason: detail ?? error.message,
              ...(blockers.length ? { blockers } : {}),
            }
          }
          return {
            state: 'blocked',
            reason: blockers.length ? blockers.join('; ') : (detail ?? error.message),
            ...(blockers.length ? { blockers } : {}),
          }
        }
        throw error
      }
    },

    async createTag(repo, input) {
      const tag = await client.json('POST', `${project(repo)}/repository/tags`, tagRecordSchema, {
        body: {
          tag_name: input.tag,
          ref: input.ref,
          ...(input.message ? { message: input.message } : {}),
        },
      })
      if (input.releaseDescription) {
        await client
          .json('POST', `${project(repo)}/releases`, anySchema, {
            body: { tag_name: input.tag, description: input.releaseDescription },
          })
          .catch(() => undefined)
      }
      return {
        name: tag.name,
        sha: tag.commit.id,
        committedAt: tag.commit.committed_date ?? tag.commit.created_at ?? tag.created_at ?? '',
        ...(tag.created_at ? { createdAt: tag.created_at } : {}),
      }
    },

    async playJob(repo, jobId) {
      const job = await client.json(
        'POST',
        `${project(repo)}/jobs/${jobId}/play`,
        pipelineActionJobSchema,
      )
      return toPipelineJob(job, job.pipeline?.id ?? 0)
    },

    async retryJob(repo, jobId) {
      const job = await client.json(
        'POST',
        `${project(repo)}/jobs/${jobId}/retry`,
        pipelineActionJobSchema,
      )
      return toPipelineJob(job, job.pipeline?.id ?? 0)
    },

    async getJobLogTail(repo, jobId, maxChars = 3000) {
      try {
        const text = await client.text('GET', `${project(repo)}/jobs/${jobId}/trace`)
        return sanitizeLogTail(text, maxChars)
      } catch (error) {
        if (isNotFound(error)) return undefined
        throw error
      }
    },
  }
}

/**
 * A `ForgeDefinition` of kind `gitlab` for the config's `forges`; `create` returns a `GitForge` over
 * the GitLab REST API v4. Repositories are projects addressed by full path, merge request ids are
 * GitLab `iid`s. The token is resolved when `create` is called. HTTP failures reject with
 * `GitLabApiError` carrying GitLab's status and message, never the token. Redirects are refused,
 * and a 429 answer is retried after `Retry-After`. `gitCredentials` returns `oauth2` and the
 * token for HTTPS git access.
 */
const mergeActionSchema = z.object({
  state: z.string().optional(),
  merge_when_pipeline_succeeds: z.boolean().optional(),
})

const mergeStatusProbeSchema = z.object({
  state: z.string().optional(),
  detailed_merge_status: z.string().optional(),
  merge_status: z.string().optional(),
  blocking_discussions_resolved: z.boolean().optional(),
  has_conflicts: z.boolean().optional(),
  draft: z.boolean().optional(),
  pipeline: z.object({ status: z.string().optional() }).nullish(),
  head_pipeline: z.object({ status: z.string().optional() }).nullish(),
})

const approvalStateSchema = z.object({
  approvals_required: z.number().optional(),
  approvals_left: z.number().optional(),
  approved: z.boolean().optional(),
})

const NON_PIPELINE_BLOCKER_DETAILS = new Set([
  'not_approved',
  'discussions_not_resolved',
  'conflict',
  'draft_status',
  'requested_changes',
  'need_rebase',
  'blocked_status',
  'jira_association_missing',
  'external_status_checks',
])

const pipelineActionJobSchema = pipelineJobSchema.extend({
  pipeline: z.object({ id: z.number() }).nullish(),
})

// oxlint-disable-next-line no-control-regex -- strips terminal ANSI escape sequences
const ANSI_ESCAPE = /\u001b\[[0-9;]*[A-Za-z]/gu
const SECRET_PATTERNS = [
  /glpat-[A-Za-z0-9_-]{12,}/gu,
  /xox[baprs]-[A-Za-z0-9-]{12,}/gu,
  /Bearer\s+[A-Za-z0-9._~+/=-]{16,}/giu,
  /(api[_-]?key|token|secret|password|authorization)(\s*[:=]\s*["']?)[^\s"',;]{6,}/giu,
]

const sanitizeLogTail = (raw: string, maxChars: number): string => {
  let clean = raw.replaceAll(ANSI_ESCAPE, '')
  for (const pattern of SECRET_PATTERNS) {
    clean = clean.replaceAll(pattern, (_match, key?: unknown, sep?: unknown) =>
      typeof key === 'string' && typeof sep === 'string' ? `${key}${sep}[redacted]` : '[redacted]',
    )
  }
  const trimmed = clean.trimEnd()
  return trimmed.length > maxChars ? trimmed.slice(trimmed.length - maxChars) : trimmed
}

const isPipelinePendingError = (message: string, status: number): boolean => {
  const lower = message.toLowerCase()
  return (
    (status === 405 || status === 406 || status === 422) &&
    (lower.includes('pipeline') ||
      lower.includes('checking') ||
      lower.includes('not yet') ||
      lower.includes('branch cannot be merged'))
  )
}

export function gitlab(options: GitLabForgeOptions): ForgeDefinition {
  return {
    kind: 'gitlab',
    url: options.url,
    create: () => createGitLabForge(options),
    gitCredentials: () => ({ username: 'oauth2', password: resolveSecret(options.token) }),
    withAccessToken: (token, personal) =>
      gitlab({ ...options, token, tokenKind: 'oauth', ...(personal && { fetch: personal }) }),
    withFetch: (wrap) => gitlab({ ...options, fetch: wrap(options.fetch ?? fetch) }),
    fetch: options.fetch ?? fetch,
  }
}
