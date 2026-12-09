import type { ChatSurface, PostedMessage } from '@holtkeeper/chat'
import type { ChatMessageRef, ChatStore } from '@holtkeeper/store'

const threadOf = (thread: Record<string, string | number>) => {
  const { thread: id } = thread
  if (typeof id !== 'string') throw new Error('not a panel thread')
  return id
}

/**
 * What a card posted to a panel thread refers to: the repository the command ran about (the
 * address's `repo`).
 */
function cardRefs(address: Record<string, string | number>): ChatMessageRef[] {
  const repo = typeof address['repo'] === 'string' ? address['repo'] : undefined
  return repo ? [{ kind: 'repo', repo }] : []
}

/**
 * The panel as a chat surface: the address is `{ thread, repo? }` (a team chat thread id and the
 * repository a command ran about), posting adds a system message with the card and its refs
 * (`cardRefs`) to that thread and updating replaces the card in place, which the page picks up on
 * its next poll.
 */
export function webSurface(chat: ChatStore, now: () => Date): ChatSurface {
  return {
    id: 'web',
    async post(thread, card): Promise<PostedMessage> {
      const message = await chat.addMessage({
        id: crypto.randomUUID(),
        threadId: threadOf(thread),
        authorType: 'system',
        body: '',
        card,
        mentions: [],
        refs: cardRefs(thread),
        createdAt: now().toISOString(),
      })
      return { surface: 'web', thread, id: message.id }
    },
    async update(posted, card) {
      if (posted.id === undefined) throw new Error('not a panel message')
      threadOf(posted.thread)
      await chat.updateMessage(posted.id, {
        card,
        refs: cardRefs(posted.thread),
        updatedAt: now().toISOString(),
      })
    },
  }
}
