import { renderFailure, renderTurnEnd } from './format.js'
import { summarizeTurn } from './summarize.js'

/**
 * Builds the turn-end (or failure) card from summary, counters and the full-body
 * document link. The notifier falls back to a bare header when this throws.
 */
export function createTurnReporter({ labelOf, reader, docPublisher, settings, logger, summarizeLlm }) {
  return async function composeTurnText(sessionId, error, meta) {
    const id = String(sessionId)
    const label = await labelOf(id)
    const turn = await reader.readTurn(id)
    const mode = settings.summaryMode ?? 'auto'
    const summary = mode === 'off'
      ? { points: [], todo: undefined, mode: 'none' }
      : await summarizeTurn({
        text: turn.body,
        llm: mode === 'auto' ? summarizeLlm : undefined,
        timeoutMs: Number(settings.summaryLlmTimeoutMs) || 8000,
        minCharsForLlm: Number(settings.summaryMinCharsForLlm) || 0,
        maxPoints: Number(settings.summaryMaxPoints) || 3,
        pointChars: Number(settings.summaryPointChars) || 60,
      })
    logger?.info?.(`summary mode=${summary.mode} points=${summary.points.length} for ${id}`)
    const startedAt = meta?.startedAt
    const durationMs = startedAt === undefined ? 0 : Math.max(0, Date.now() - startedAt)
    const doc = await docPublisher.ensureSessionDoc(id, label, summary, turn.body, {
      durationMs,
      tools: turn.tools,
      files: turn.files,
    }).catch(() => undefined)
    const docUrl = doc?.anchorUrl ?? doc?.url
    if (error !== undefined) return renderFailure({ label, reason: String(error), todo: summary.todo, docUrl })
    return renderTurnEnd({
      label,
      durationMs,
      headline: summary.headline,
      points: summary.points,
      todo: summary.todo,
      docUrl,
    })
  }
}
