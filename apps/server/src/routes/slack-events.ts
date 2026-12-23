import { randomUUID } from 'node:crypto'

import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'

import type { Env, ServerDeps } from '../context.ts'
import { rememberSubteamsFromText } from '../slack-ops/executor.ts'
import { type IncomingSlackOpsMessage, slackOpsServiceFor } from '../slack-ops/service.ts'
import { slackConnection } from '../slack/connection.ts'
import {
  type SlackMessage,
  type SlackReviews,
  createSlackReviews,
  newMergeRequestLinks,
} from '../slack/service.ts'
import { SLACK_SIGNATURE_MAX_AGE_SECONDS, verifySlackSignature } from '../slack/signature.ts'

/** How long an event id is remembered to drop Slack's retries of it. */
const EVENT_MEMORY_SECONDS = 60 * 60

const LOCAL_EVENT_MEMORY = 1000

/** Slack event payloads are small; anything larger is refused before it is read. */
const MAX_BODY_BYTES = 1024 * 1024

const handledSubtypes = new Set<string | undefined>([undefined, 'thread_broadcast', 'file_share'])

const handledChannelTypes = new Set<string | undefined>([undefined, 'channel', 'group'])

const opsChannelTypes = new Set<string | undefined>([undefined, 'channel', 'group', 'im', 'mpim'])

const isDirectMessageEvent = (channel: string, channelType?: string): boolean =>
  channelType === 'im' || channel.startsWith('D')

const userProfileFlagsSchema = z
  .object({
    is_restricted: z.boolean().optional(),
    is_ultra_restricted: z.boolean().optional(),
  })
  .optional()

const innerMessageSchema = z.object({
  type: z.string().optional(),
  subtype: z.string().optional(),
  ts: z.string().optional(),
  thread_ts: z.string().optional(),
  user: z.string().optional(),
  user_team: z.string().optional(),
  user_profile: userProfileFlagsSchema,
  text: z.string().optional(),
  bot_id: z.string().optional(),
})

const messageEventSchema = innerMessageSchema.extend({
  type: z.literal('message'),
  channel: z.string(),
  channel_type: z.string().optional(),
  message: innerMessageSchema.optional(),
  previous_message: innerMessageSchema.optional(),
})

const appMentionEventSchema = z.object({
  type: z.literal('app_mention'),
  channel: z.string(),
  user: z.string().optional(),
  user_team: z.string().optional(),
  user_profile: userProfileFlagsSchema,
  text: z.string(),
  ts: z.string(),
  thread_ts: z.string().optional(),
  bot_id: z.string().optional(),
})

const envelopeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('url_verification'), challenge: z.string() }),
  z.object({
    type: z.literal('event_callback'),
    team_id: z.string().optional(),
    event_id: z.string().optional(),
    event: z.looseObject({ type: z.string() }),
  }),
])

const isPlainMessage = (message: z.infer<typeof innerMessageSchema>) =>
  handledSubtypes.has(message.subtype) && message.bot_id === undefined

/**
 * The message an event asks to look at, or `undefined` for events the review status ignores:
 * other event types, direct messages, bot messages and subtypes other than plain messages,
 * thread broadcasts and file shares. An edit (`message_changed`) yields the new text with the
 * old one as `previousText`, so only links it added are handled.
 */
export function slackMessageOf(event: unknown): SlackMessage | undefined {
  const parsed = messageEventSchema.safeParse(event)
  if (!parsed.success) return undefined
  const message = parsed.data
  if (!handledChannelTypes.has(message.channel_type)) return undefined
  if (message.subtype === 'message_changed') {
    const edited = message.message
    if (!edited?.ts || edited.text === undefined || !isPlainMessage(edited)) return undefined
    return {
      channel: message.channel,
      ts: edited.ts,
      text: edited.text,
      previousText: message.previous_message?.text ?? '',
    }
  }
  if (!isPlainMessage(message) || !message.ts || message.text === undefined) return undefined
  return { channel: message.channel, ts: message.ts, text: message.text }
}

const eventIsGuest = (
  teamId: string | undefined,
  item: {
    user_team?: string | undefined
    user_profile?: {
      is_restricted?: boolean | undefined
      is_ultra_restricted?: boolean | undefined
    }
  },
): boolean =>
  item.user_profile?.is_restricted === true ||
  item.user_profile?.is_ultra_restricted === true ||
  Boolean(teamId && item.user_team && item.user_team !== teamId)

function slackOpsMessageOf(event: unknown, teamId?: string): IncomingSlackOpsMessage | undefined {
  const mention = appMentionEventSchema.safeParse(event)
  if (mention.success && mention.data.bot_id === undefined) {
    const isGuest = eventIsGuest(teamId, mention.data)
    const isDirectMessage = isDirectMessageEvent(mention.data.channel)
    return {
      channel: mention.data.channel,
      ts: mention.data.ts,
      text: mention.data.text,
      isMention: true,
      ...(isDirectMessage ? { isDirectMessage: true } : {}),
      ...(mention.data.user ? { user: mention.data.user } : {}),
      ...(mention.data.thread_ts ? { threadTs: mention.data.thread_ts } : {}),
      ...(isGuest ? { isGuest: true } : {}),
    }
  }
  const parsed = messageEventSchema.safeParse(event)
  if (!parsed.success) return undefined
  const message = parsed.data
  if (!opsChannelTypes.has(message.channel_type)) return undefined
  if (message.subtype === 'message_changed') return undefined
  if (!isPlainMessage(message) || !message.ts || message.text === undefined) return undefined
  const isGuest = eventIsGuest(teamId, message)
  const isDirectMessage = isDirectMessageEvent(message.channel, message.channel_type)
  return {
    channel: message.channel,
    ts: message.ts,
    text: message.text,
    ...(isDirectMessage ? { isDirectMessage: true } : {}),
    ...(message.user ? { user: message.user } : {}),
    ...(message.thread_ts ? { threadTs: message.thread_ts } : {}),
    ...(isGuest ? { isGuest: true } : {}),
  }
}

const deletionSchema = z.object({
  type: z.literal('message'),
  subtype: z.literal('message_deleted'),
  channel: z.string(),
  deleted_ts: z.string(),
})

/** The message a `message_deleted` event removed, or `undefined` for other events. */
function slackDeletionOf(event: unknown): { channel: string; ts: string } | undefined {
  const parsed = deletionSchema.safeParse(event)
  return parsed.success ? { channel: parsed.data.channel, ts: parsed.data.deleted_ts } : undefined
}

const unsigned = () => new HTTPException(401, { message: 'invalid Slack signature' })

const freshTimestamp = (timestamp: string | undefined, now: Date) =>
  timestamp !== undefined &&
  /^\d+$/.test(timestamp) &&
  Math.abs(now.getTime() / 1000 - Number(timestamp)) <= SLACK_SIGNATURE_MAX_AGE_SECONDS

/**
 * Slack Events API (`POST /slack/events`, no session: the request is authenticated by its Slack
 * signature over the raw body with the stored signing secret, at most five minutes old). Answers
 * `url_verification` with its challenge; acknowledges events at once and hands message events
 * to the Slack review status in the background (`deps.onBackground`); a deleted message is
 * forgotten. A message event that links a merge request is handled once across processes
 * sharing the store, so Slack's retries are acknowledged and dropped. 401 for missing, bad or
 * stale signature headers (checked before the body is read), 413 for a body over 1 MB, 404
 * while no Slack credential is stored.
 */
export function slackEventRoutes(deps: ServerDeps) {
  const app = new Hono<Env>()
  const slack: SlackReviews = deps.slackReviews ?? createSlackReviews(deps)
  const recent = new Set<string>()

  const firstDelivery = async (eventId: string | undefined) => {
    if (!eventId) return true
    const key = `slack:event:${eventId}`
    const kv = deps.store.kv
    if (kv?.acquireLease) {
      const holder = randomUUID()
      const lease = await kv.acquireLease(key, holder, EVENT_MEMORY_SECONDS, deps.now())
      return lease.holder === holder
    }
    if (recent.has(key)) return false
    recent.add(key)
    if (recent.size > LOCAL_EVENT_MEMORY) recent.delete(recent.values().next().value ?? key)
    return true
  }

  const requireSignedHeaders = async (
    c: { req: { header: (name: string) => string | undefined } },
    next: () => Promise<void>,
  ) => {
    const timestamp = c.req.header('x-slack-request-timestamp')
    if (!c.req.header('x-slack-signature') || !freshTimestamp(timestamp, deps.now()))
      throw unsigned()
    await next()
  }

  const verifyBody = async (c: {
    req: { header: (name: string) => string | undefined; text: () => Promise<string> }
  }) => {
    const connection = await slackConnection(deps)
    if (!connection) throw new HTTPException(404, { message: 'Slack is not connected' })
    const body = await c.req.text()
    const signed = verifySlackSignature({
      signingSecret: connection.signingSecret,
      timestamp: c.req.header('x-slack-request-timestamp'),
      signature: c.req.header('x-slack-signature'),
      body,
      now: deps.now(),
    })
    if (!signed) throw unsigned()
    return body
  }

  app.post(
    '/slack/events',
    requireSignedHeaders,
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new HTTPException(413, { message: 'body too large' })
      },
    }),
    async (c) => {
      const body = await verifyBody(c)
      let json: unknown
      try {
        json = JSON.parse(body)
      } catch {
        throw new HTTPException(400, { message: 'invalid body' })
      }
      const envelope = envelopeSchema.safeParse(json)
      if (!envelope.success) return c.json({ ok: true })
      if (envelope.data.type === 'url_verification')
        return c.json({ challenge: envelope.data.challenge })
      const deleted = slackDeletionOf(envelope.data.event)
      if (deleted) {
        const forgotten = slack.forgetMessage(deleted.channel, deleted.ts)
        deps.onBackground?.(forgotten)
        if (deps.store.slackOps) {
          deps.onBackground?.(slackOpsServiceFor(deps).forgetMessage(deleted.channel, deleted.ts))
        }
        return c.json({ ok: true })
      }
      const message = slackMessageOf(envelope.data.event)
      const opsMessage = slackOpsMessageOf(envelope.data.event, envelope.data.team_id)
      if (opsMessage && !opsMessage.isDirectMessage && opsMessage.text.includes('<!subteam^')) {
        deps.onBackground?.(
          rememberSubteamsFromText(deps, opsMessage.channel, opsMessage.text).catch(() => {}),
        )
      }
      const hasLinks = !!message && newMergeRequestLinks(message, deps.config.forges).length > 0
      const opsChannel =
        opsMessage && deps.store.slackOps
          ? await deps.store.slackOps.getChannel(opsMessage.channel).catch(() => undefined)
          : undefined
      const isPlaybookSmart =
        Boolean(opsChannel?.enabled) &&
        (opsChannel?.mode ?? 'playbook') === 'playbook' &&
        opsChannel?.triggerMode !== 'mention'
      const handlesOps =
        !!opsMessage &&
        (isPlaybookSmart || Boolean(opsMessage.isMention) || Boolean(opsMessage.isDirectMessage))
      if (!hasLinks && !handlesOps) return c.json({ ok: true })
      if (!(await firstDelivery(envelope.data.event_id))) return c.json({ ok: true })
      if (hasLinks && message) {
        const handled = slack.handleMessage(message)
        deps.onBackground?.(handled)
      }
      if (handlesOps && opsMessage) {
        const opsHandled = slackOpsServiceFor(deps)
          .handleSlackMessage(opsMessage)
          .catch((error: unknown) => console.error('slack-ops: handleSlackMessage failed', error))
        deps.onBackground?.(opsHandled)
      }
      return c.json({ ok: true })
    },
  )

  app.post(
    '/slack/interactions',
    requireSignedHeaders,
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: () => {
        throw new HTTPException(413, { message: 'body too large' })
      },
    }),
    async (c) => {
      const body = await verifyBody(c)
      const rawPayload = new URLSearchParams(body).get('payload')
      if (!rawPayload) throw new HTTPException(400, { message: 'missing payload' })
      let payload: unknown
      try {
        payload = JSON.parse(rawPayload)
      } catch {
        throw new HTTPException(400, { message: 'invalid payload' })
      }
      const work = slackOpsServiceFor(deps)
        .handleInteraction(payload)
        .catch((error: unknown) => console.error('slack-ops: handleInteraction failed', error))
      deps.onBackground?.(work)
      return c.json({ ok: true })
    },
  )

  return app
}
