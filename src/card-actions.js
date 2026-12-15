import { acceptCardAction, parseActionValue } from './cards.js'
import { relayKey } from './keys.js'

/**
 * Turns validated `card.action.trigger` events into waiter settlements.
 *
 * Only the owner may operate; each event_id is handled once; the action must match
 * a pending waiter of the same kind/question and its card message must be the
 * current card of that request.
 */
export function createCardActionHandler({ waits, bridge, config, logger, dedupeLimit = 500 }) {
  const seen = new Set()
  return function handle(event) {
    if (!acceptCardAction(event, config)) return false
    const eventId = String(event.event_id ?? '')
    if (eventId !== '') {
      if (seen.has(eventId)) return true
      seen.add(eventId)
      if (seen.size > dedupeLimit) seen.delete(seen.values().next().value)
    }
    const action = parseActionValue(event.action_value)
    if (action === undefined) return true
    const waiter = waits.get(action.requestId)
    if (waiter === undefined) {
      logger?.info?.(`card action ignored: no waiter for ${action.requestId}`)
      return true
    }
    if (waiter.kind !== undefined && waiter.kind !== action.action) return true
    if (action.questionId !== undefined && waiter.questionId !== action.questionId) return true
    const messageId = String(event.message_id ?? '')
    if (!waiter.messageIds.includes(messageId)) return true
    if (waiter.currentMessageId !== undefined && messageId !== waiter.currentMessageId) {
      if (typeof bridge?.reply === 'function') {
        void bridge.reply(
          messageId,
          '这是前面那道题的卡片，请引用最新那条提问来回答。',
          relayKey('qw', `${action.requestId}:${messageId}`),
        ).catch(() => {})
      }
      return true
    }
    if (action.action === 'question') {
      const count = Number(waiter.optionCount) || 0
      if (action.optionIndex >= count) return true
    }
    waits.delete(action.requestId)
    const text = action.action === 'approval'
      ? (action.decision === 'approve' ? '1' : '2')
      : String(action.optionIndex + 1)
    waiter.resolve({ text, messageId: undefined, card: { token: event.token, messageId } })
    return true
  }
}
