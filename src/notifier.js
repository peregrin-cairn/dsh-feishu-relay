import { relayKey } from './keys.js'
import { PREFIX, sessionLabel } from './format.js'

/**
 * Sends one card when a turn ends or fails.
 *
 * The card's text is built by `compose` (rules + optional LLM + optional document
 * link), which lives in `index.js` because it needs the session log. Keeping that
 * out of here means this module only owns delivery, dedupe and the ledger row.
 */
export function createNotifier({
  bridge,
  state,
  config,
  listSessions,
  compose,
  isWatched,
  notices,
  logger,
  now = Date.now,
  deliverables,
}) {
  const errors = new Map()
  const lastSent = new Map()

  async function sessionInfo(sessionId) {
    const list = await listSessions().catch(() => [])
    const summary = list.find(item => String(item.sessionId) === sessionId)
    if (summary !== undefined && summary.origin === 'subagent') return undefined
    if (summary === undefined) {
      const refreshed = await listSessions().catch(() => [])
      const again = refreshed.find(item => String(item.sessionId) === sessionId)
      if (again !== undefined && again.origin === 'subagent') return undefined
      logger?.info?.(`[dsh-feishu-relay] session ${sessionId} absent from list; skipped`)
      return undefined
    }
    return summary
  }

  /** Falls back to a bare header when composition fails: a silent turn is worse. */
  async function textOf(sessionId, error, meta) {
    if (typeof compose === 'function') {
      try {
        const text = await compose(sessionId, error, meta)
        if (typeof text === 'string' && text.trim() !== '') return text
      } catch (composeError) {
        logger?.warn?.(`[dsh-feishu-relay] compose failed: ${String(composeError)}`)
      }
    }
    const header = `${error === undefined ? PREFIX.done : PREFIX.failed}${sessionLabel({ sessionId })}`
    return header
  }

  async function flush(sessionId, error, meta) {
    if (isWatched !== undefined && !isWatched(sessionId)) {
      logger?.info?.(`session ${sessionId} is not watched; notify skipped`)
      return
    }
    const info = await sessionInfo(sessionId)
    if (info === undefined) return
    const text = await textOf(sessionId, error, meta)
    const notice = notices?.push({
      id: `nf:${sessionId}:${String(now())}`,
      kind: 'notify',
      sessionId,
      title: info.cwd?.split(/[\\/]/).pop() ?? String(sessionId).slice(-8),
      preview: error === undefined ? '轮次结束通知' : '任务报错通知',
    })
    try {
      if (typeof deliverables === 'function') {
        try { await deliverables(sessionId, `n:${sessionId}:${String(now())}`) } catch (deliverError) {
          logger?.warn?.(`[dsh-feishu-relay] deliverable scan failed: ${String(deliverError)}`)
        }
      }
      // A turn-end card links to its document, and only a Feishu post renders that
      // URL as tappable; plain text leaves it dead. Fall back when the transport
      // has no markdown mode so the notification is never lost.
      const key = relayKey('n', `${sessionId}:${String(now())}`)
      const sent = typeof bridge.sendMarkdown === 'function'
        ? await bridge.sendMarkdown(text, key)
        : await bridge.send(text, key, { attach: false })
      const messageId = sent?.data?.message_id
      if (messageId !== undefined && state !== undefined) {
        const requestId = relayKey('nf', messageId)
        await state.putRequest({ requestId, sessionId, kind: 'notify', feishuMessageIds: [messageId], state: 'done' })
      }
      if (notice !== undefined) notices?.complete(notice.id, 'done')
    }
    catch (sendError) {
      if (notice !== undefined) notices?.complete(notice.id, 'failed')
      logger?.warn?.(`[dsh-feishu-relay] notify failed: ${String(sendError)}`)
    }
  }

  return {
    async handleStatus(sessionId, isRunning, meta) {
      const id = String(sessionId)
      logger?.info?.(`status ${id} running=${String(isRunning)}`)
      if (isRunning) return
      const error = errors.get(id)
      errors.delete(id)
      if (config.notifyOnTurnEnd === false) { logger?.info?.('notifyOnTurnEnd disabled; skipped'); return }
      const last = lastSent.get(id) ?? 0
      const configuredDedupe = Number(config.notifyDedupeMs)
      const dedupeMs = Number.isFinite(configuredDedupe) ? Math.max(0, configuredDedupe) : 10000
      if (now() - last < dedupeMs) { logger?.info?.('dedupe window; skipped'); return }
      lastSent.set(id, now())
      await flush(id, error, meta)
    },
    async handleError(sessionId, message) {
      if (config.notifyOnError === false) return
      if (config.notifyOnTurnEnd === false) return
      errors.set(String(sessionId), String(message))
    },
  }
}
