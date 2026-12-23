import { z } from 'zod'

/** What one Slack Web API call answered; `error` is Slack's error code or a transport failure. */
interface SlackResult {
  ok: boolean
  error?: string
}

/** The Slack Web API calls the review status needs: reactions only. Implementations never throw. */
export interface SlackApi {
  /**
   * `reactions.add`; `already_reacted` counts as success. An emoji the workspace lacks answers
   * `invalid_name`.
   */
  addReaction(input: { channel: string; ts: string; name: string }): Promise<SlackResult>
  /** `reactions.remove`; `no_reaction` and `invalid_name` (no such emoji) count as success. */
  removeReaction(input: { channel: string; ts: string; name: string }): Promise<SlackResult>
}

/** A message `chat.postMessage` or `chat.update` sends: fallback text and Block Kit blocks. */
export interface SlackMessageBody {
  /** Shown in notifications and where blocks cannot be rendered. */
  text: string
  blocks?: readonly Record<string, unknown>[]
}

/** What posting or updating a message answered; `ts` identifies the message on success. */
interface SlackPostResult extends SlackResult {
  ts?: string
  channel?: string
  /** Set by `chat.getPermalink` only. */
  permalink?: string
}

/**
 * The Slack Web API calls that post and edit the bot's messages: release announcements and the
 * status replies of the review status. Implementations never throw.
 */
export interface SlackPoster {
  /**
   * `chat.postMessage` as the bot, in the thread of `threadTs` when given; needs the
   * `chat:write` scope.
   */
  post(input: { channel: string; threadTs?: string } & SlackMessageBody): Promise<SlackPostResult>
  /** `chat.update` of a message the bot posted. */
  update(input: { channel: string; ts: string } & SlackMessageBody): Promise<SlackPostResult>
  /** `chat.delete` of a message the bot posted. */
  remove?(input: { channel: string; ts: string }): Promise<SlackResult>
  /** `chat.getPermalink`: a link that opens the message; `undefined` when Slack gave none. */
  permalink?(input: { channel: string; ts: string }): Promise<string | undefined>
}

interface SlackBotInfo {
  botId?: string
  userId?: string
  team?: string
  teamId?: string
  url?: string
}

interface SlackChannelInfo {
  id: string
  name: string
  isPrivate: boolean
  isMember: boolean
}

interface SlackUserInfo {
  id: string
  name: string
  realName: string
  email?: string
  isBot: boolean
  isGuest?: boolean
}

interface SlackUserGroupInfo {
  id: string
  handle: string
  name: string
}

interface SlackThreadMessage {
  ts: string
  user?: string
  botId?: string
  text: string
  files?: { id: string; name: string; mimetype?: string; urlPrivate?: string }[]
}

export interface SlackDirectory {
  authTest(): Promise<SlackBotInfo | undefined>
  listChannels(): Promise<SlackChannelInfo[]>
  userInfo(userId: string): Promise<SlackUserInfo | undefined>
  lookupUserByEmail?(email: string): Promise<SlackUserInfo | undefined>
  listUsers?(): Promise<SlackUserInfo[]>
  listUserChannels?(userId: string): Promise<string[]>
  listUserGroups?(): Promise<SlackUserGroupInfo[]>
  listChannelHistory?(input: { channel: string; limit?: number }): Promise<SlackThreadMessage[]>
  listThreadReplies?(input: {
    channel: string
    threadTs: string
    limit?: number
  }): Promise<SlackThreadMessage[]>
}

/** Options of `slackWebApi` and `slackWebPoster`. */
export interface SlackWebApiOptions {
  token: string
  /** Default: global `fetch`. */
  fetch?: typeof fetch
  /** Default: `https://slack.com/api`. */
  baseUrl?: string
  /** Rate-limited calls are retried this often, after Slack's `Retry-After`. Default 3. */
  retries?: number
  /** A `Retry-After` longer than this gives up instead of waiting. Default 30 s. */
  maxWaitMs?: number
  /**
   * Rate-limit waits of all calls through this client together stay under this; a wait that
   * would exceed it gives up instead. Default 30 s.
   */
  budgetMs?: number
  /** Each request is aborted after this long. Default 10 s. */
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  log?: (line: string) => void
}

const answerSchema = z
  .object({
    ok: z.boolean().optional().catch(undefined),
    error: z.string().optional().catch(undefined),
    ts: z.string().optional().catch(undefined),
    channel: z.string().optional().catch(undefined),
    permalink: z.string().optional().catch(undefined),
  })
  .catch({})

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** One Web API method call with retries on 429; never throws. */
function slackCaller(options: SlackWebApiOptions) {
  const fetchFn = options.fetch ?? fetch
  const baseUrl = options.baseUrl ?? 'https://slack.com/api'
  const retries = options.retries ?? 3
  const maxWaitMs = options.maxWaitMs ?? 30_000
  const timeoutMs = options.timeoutMs ?? 10_000
  let budgetMs = options.budgetMs ?? 30_000
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms))
  const log = options.log ?? ((line: string) => console.error(line))

  const call = async (
    method: string,
    body: Record<string, unknown>,
    harmless: readonly string[] = [],
    quiet: readonly string[] = [],
    // Read methods such as chat.getPermalink take form fields, not JSON.
    form = false,
  ): Promise<SlackPostResult> => {
    for (let attempt = 0; ; attempt++) {
      let response: Response
      try {
        // oxlint-disable-next-line no-await-in-loop -- retries wait for the previous answer
        response = await fetchFn(`${baseUrl}/${method}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${options.token}`,
            'content-type': form
              ? 'application/x-www-form-urlencoded'
              : 'application/json; charset=utf-8',
          },
          body: form
            ? new URLSearchParams(
                Object.entries(body).map(([name, value]): [string, string] => [
                  name,
                  String(value),
                ]),
              ).toString()
            : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        log(`slack ${method}: ${messageOf(error)}`)
        return { ok: false, error: messageOf(error) }
      }
      if (response.status === 429) {
        const waitMs = Number(response.headers.get('retry-after') ?? '1') * 1000
        if (
          attempt >= retries ||
          !Number.isFinite(waitMs) ||
          waitMs > maxWaitMs ||
          waitMs > budgetMs
        ) {
          log(`slack ${method}: rate limited`)
          return { ok: false, error: 'ratelimited' }
        }
        budgetMs -= Math.max(waitMs, 0)
        // oxlint-disable-next-line no-await-in-loop -- see above
        await sleep(Math.max(waitMs, 0))
        continue
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      const answer = answerSchema.parse(await response.json().catch(() => undefined))
      if (answer.ok === true)
        return {
          ok: true,
          ...(answer.ts !== undefined && { ts: answer.ts }),
          ...(answer.channel !== undefined && { channel: answer.channel }),
          ...(answer.permalink !== undefined && { permalink: answer.permalink }),
        }
      const error = answer.error ?? `HTTP ${response.status}`
      if (harmless.includes(error)) return { ok: true }
      if (!quiet.includes(error)) log(`slack ${method}: ${error}`)
      return { ok: false, error }
    }
  }

  return call
}

const resultOf = async (pending: Promise<SlackPostResult>): Promise<SlackResult> => {
  const { ok, error } = await pending
  return error === undefined ? { ok } : { ok, error }
}

/**
 * A `SlackApi` over `fetch` with a bot token. A 429 is retried after its `Retry-After`, within
 * the client's wait budget; failures
 * (HTTP, network, Slack errors other than the harmless ones) are logged, except `invalid_name`
 * of `reactions.add` that callers handle, and answered as `{ ok: false, error }`, never thrown.
 */
export function slackWebApi(options: SlackWebApiOptions): SlackApi {
  const call = slackCaller(options)
  return {
    addReaction: ({ channel, ts, name }) =>
      resultOf(
        call(
          'reactions.add',
          { channel, timestamp: ts, name },
          ['already_reacted'],
          ['invalid_name'],
        ),
      ),
    removeReaction: ({ channel, ts, name }) =>
      resultOf(
        call('reactions.remove', { channel, timestamp: ts, name }, ['no_reaction', 'invalid_name']),
      ),
  }
}

const messageBody = (message: SlackMessageBody) => ({
  text: message.text,
  ...(message.blocks && { blocks: message.blocks }),
})

/**
 * A `SlackPoster` over `fetch` with a bot token, with the retries, wait budget and logging of
 * `slackWebApi`. Link and media previews are off, so a message with many links stays compact.
 */
export function slackWebPoster(options: SlackWebApiOptions): SlackPoster {
  const call = slackCaller(options)
  return {
    post: ({ channel, threadTs, ...message }) =>
      call('chat.postMessage', {
        channel,
        ...(threadTs !== undefined && { thread_ts: threadTs }),
        ...messageBody(message),
        unfurl_links: false,
        unfurl_media: false,
      }),
    update: ({ channel, ts, ...message }) =>
      call('chat.update', { channel, ts, ...messageBody(message) }),
    remove: ({ channel, ts }) =>
      resultOf(call('chat.delete', { channel, ts }, ['message_not_found'])),
    permalink: async ({ channel, ts }) =>
      (await call('chat.getPermalink', { channel, message_ts: ts }, [], [], true)).permalink,
  }
}

const authTestSchema = z.object({
  ok: z.boolean().optional(),
  user_id: z.string().optional(),
  bot_id: z.string().optional(),
  team: z.string().optional(),
  team_id: z.string().optional(),
  url: z.string().optional(),
})

const conversationsPageSchema = z.object({
  ok: z.boolean().optional(),
  channels: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        is_private: z.boolean().optional(),
        is_member: z.boolean().optional(),
        is_archived: z.boolean().optional(),
      }),
    )
    .optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
})

const userInfoSchema = z.object({
  ok: z.boolean().optional(),
  user: z
    .object({
      id: z.string(),
      name: z.string().optional(),
      real_name: z.string().optional(),
      is_bot: z.boolean().optional(),
      is_restricted: z.boolean().optional(),
      is_ultra_restricted: z.boolean().optional(),
      is_stranger: z.boolean().optional(),
      is_invited_user: z.boolean().optional(),
      profile: z
        .object({
          real_name: z.string().optional(),
          display_name: z.string().optional(),
          email: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
})

const userGroupsSchema = z.object({
  ok: z.boolean().optional(),
  usergroups: z
    .array(
      z.object({
        id: z.string(),
        handle: z.string().optional(),
        name: z.string().optional(),
      }),
    )
    .optional(),
})

const usersListPageSchema = z.object({
  ok: z.boolean().optional(),
  members: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        real_name: z.string().optional(),
        deleted: z.boolean().optional(),
        is_bot: z.boolean().optional(),
        is_restricted: z.boolean().optional(),
        is_ultra_restricted: z.boolean().optional(),
        is_stranger: z.boolean().optional(),
        is_invited_user: z.boolean().optional(),
        profile: z
          .object({
            real_name: z.string().optional(),
            display_name: z.string().optional(),
            email: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
})

const threadRepliesSchema = z.object({
  ok: z.boolean().optional(),
  messages: z
    .array(
      z.object({
        ts: z.string(),
        user: z.string().optional(),
        bot_id: z.string().optional(),
        text: z.string().optional(),
        files: z
          .array(
            z.object({
              id: z.string(),
              name: z.string().optional(),
              mimetype: z.string().optional(),
              url_private: z.string().optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
})

const MAX_DIRECTORY_CHANNELS = 500

const toSlackUserInfo = (u: NonNullable<z.infer<typeof userInfoSchema>['user']>): SlackUserInfo => {
  const name = u.name ?? u.id
  const realName = u.real_name || u.profile?.real_name || u.profile?.display_name || name
  const email = u.profile?.email
  const isGuest =
    u.is_restricted === true ||
    u.is_ultra_restricted === true ||
    u.is_stranger === true ||
    u.is_invited_user === true
  return {
    id: u.id,
    name,
    realName,
    ...(email ? { email } : {}),
    isBot: u.is_bot === true,
    ...(isGuest ? { isGuest: true } : {}),
  }
}

export function slackWebDirectory(options: SlackWebApiOptions): SlackDirectory {
  const fetchFn = options.fetch ?? fetch
  const baseUrl = options.baseUrl ?? 'https://slack.com/api'
  const timeoutMs = options.timeoutMs ?? 10_000
  const log = options.log ?? ((line: string) => console.error(line))

  const getJson = async (method: string, params: Record<string, string> = {}) => {
    try {
      const qs = new URLSearchParams(params).toString()
      const response = await fetchFn(`${baseUrl}/${method}${qs ? `?${qs}` : ''}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${options.token}` },
        signal: AbortSignal.timeout(timeoutMs),
      })
      return await response.json().catch(() => undefined)
    } catch (error) {
      log(`slack ${method}: ${messageOf(error)}`)
      return undefined
    }
  }

  return {
    async authTest() {
      const raw = await getJson('auth.test')
      const parsed = authTestSchema.safeParse(raw)
      if (!parsed.success || parsed.data.ok !== true) return undefined
      return {
        ...(parsed.data.bot_id ? { botId: parsed.data.bot_id } : {}),
        ...(parsed.data.user_id ? { userId: parsed.data.user_id } : {}),
        ...(parsed.data.team ? { team: parsed.data.team } : {}),
        ...(parsed.data.team_id ? { teamId: parsed.data.team_id } : {}),
        ...(parsed.data.url ? { url: parsed.data.url } : {}),
      }
    },
    async listChannels() {
      const out: SlackChannelInfo[] = []
      let cursor = ''
      while (out.length < MAX_DIRECTORY_CHANNELS) {
        const params: Record<string, string> = {
          types: 'public_channel,private_channel',
          exclude_archived: 'true',
          limit: '200',
          ...(cursor ? { cursor } : {}),
        }
        // oxlint-disable-next-line no-await-in-loop -- sequential Slack cursor pagination
        const raw = await getJson('conversations.list', params)
        const parsed = conversationsPageSchema.safeParse(raw)
        if (!parsed.success || parsed.data.ok !== true) break
        for (const ch of parsed.data.channels ?? []) {
          if (ch.is_archived) continue
          out.push({
            id: ch.id,
            name: ch.name ?? ch.id,
            isPrivate: ch.is_private === true,
            isMember: ch.is_member === true,
          })
          if (out.length >= MAX_DIRECTORY_CHANNELS) break
        }
        const next = parsed.data.response_metadata?.next_cursor?.trim() ?? ''
        if (!next) break
        cursor = next
      }
      return out
    },
    async userInfo(userId) {
      const raw = await getJson('users.info', { user: userId })
      const parsed = userInfoSchema.safeParse(raw)
      if (!parsed.success || parsed.data.ok !== true || !parsed.data.user) return undefined
      return toSlackUserInfo(parsed.data.user)
    },
    async lookupUserByEmail(email) {
      const raw = await getJson('users.lookupByEmail', { email })
      const parsed = userInfoSchema.safeParse(raw)
      if (!parsed.success || parsed.data.ok !== true || !parsed.data.user) return undefined
      return toSlackUserInfo(parsed.data.user)
    },
    async listUsers() {
      const out: SlackUserInfo[] = []
      let cursor = ''
      while (out.length < 1000) {
        const params: Record<string, string> = {
          limit: '200',
          ...(cursor ? { cursor } : {}),
        }
        // oxlint-disable-next-line no-await-in-loop -- sequential Slack cursor pagination
        const raw = await getJson('users.list', params)
        const parsed = usersListPageSchema.safeParse(raw)
        if (!parsed.success || parsed.data.ok !== true) break
        for (const member of parsed.data.members ?? []) {
          if (member.deleted) continue
          out.push(toSlackUserInfo(member))
          if (out.length >= 1000) break
        }
        const next = parsed.data.response_metadata?.next_cursor?.trim() ?? ''
        if (!next) break
        cursor = next
      }
      return out
    },
    async listUserChannels(userId) {
      const out: string[] = []
      let cursor = ''
      while (out.length < MAX_DIRECTORY_CHANNELS) {
        const params: Record<string, string> = {
          user: userId,
          types: 'public_channel,private_channel',
          exclude_archived: 'true',
          limit: '200',
          ...(cursor ? { cursor } : {}),
        }
        // oxlint-disable-next-line no-await-in-loop -- sequential Slack cursor pagination
        const raw = await getJson('users.conversations', params)
        const parsed = conversationsPageSchema.safeParse(raw)
        if (!parsed.success || parsed.data.ok !== true) break
        for (const ch of parsed.data.channels ?? []) {
          if (ch.is_archived) continue
          out.push(ch.id)
          if (out.length >= MAX_DIRECTORY_CHANNELS) break
        }
        const next = parsed.data.response_metadata?.next_cursor?.trim() ?? ''
        if (!next) break
        cursor = next
      }
      return out
    },
    async listUserGroups() {
      const raw = await getJson('usergroups.list')
      const parsed = userGroupsSchema.safeParse(raw)
      if (!parsed.success || parsed.data.ok !== true) return []
      return (parsed.data.usergroups ?? [])
        .filter((g) => Boolean(g.handle))
        .map((g) => ({
          id: g.id,
          handle: g.handle!,
          name: g.name ?? g.handle!,
        }))
    },
    async listChannelHistory({ channel, limit = 30 }) {
      const raw = await getJson('conversations.history', {
        channel,
        limit: String(Math.min(Math.max(limit, 1), 100)),
      })
      const parsed = threadRepliesSchema.safeParse(raw)
      if (!parsed.success || parsed.data.ok !== true) return []
      return (parsed.data.messages ?? []).map((msg) => ({
        ts: msg.ts,
        ...(msg.user ? { user: msg.user } : {}),
        ...(msg.bot_id ? { botId: msg.bot_id } : {}),
        text: msg.text ?? '',
      }))
    },
    async listThreadReplies({ channel, threadTs, limit = 40 }) {
      const raw = await getJson('conversations.replies', {
        channel,
        ts: threadTs,
        limit: String(Math.min(Math.max(limit, 1), 100)),
      })
      const parsed = threadRepliesSchema.safeParse(raw)
      if (!parsed.success || parsed.data.ok !== true) return []
      return (parsed.data.messages ?? []).map((msg) => ({
        ts: msg.ts,
        ...(msg.user ? { user: msg.user } : {}),
        ...(msg.bot_id ? { botId: msg.bot_id } : {}),
        text: msg.text ?? '',
        ...(msg.files?.length
          ? {
              files: msg.files.map((f) => ({
                id: f.id,
                name: f.name ?? f.id,
                ...(f.mimetype ? { mimetype: f.mimetype } : {}),
                ...(f.url_private ? { urlPrivate: f.url_private } : {}),
              })),
            }
          : {}),
      }))
    },
  }
}
