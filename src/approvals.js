import { relayKey } from './keys.js'
import { renderApproval as renderApprovalCard, renderReceipt, sessionLabel } from './format.js'
import { buildApprovalCard, buildResolvedCard } from './cards.js'

/**
 * Web outcomes that end the relay's own handling: a human decided, or the request
 * was withdrawn with its signal.
 *
 * `unavailable` is deliberately absent. It means the web answerer could not answer
 * (missing, throwing, or off-vocabulary), which is exactly when Feishu must take
 * over. Racing a promise that already settled `unavailable` would resolve instantly
 * and force an immediate expiry, so that case is handled separately.
 */
const SETTLED_DECISIONS = new Set(['allowed-once', 'rejected', 'cancelled'])
const MAX_PATTERN_LENGTH = 200

/**
 * Whether this call matches one of the configured read-only patterns.
 *
 * A whitelisted call is approved without asking anybody, so patterns are plain
 * regexes over `toolName + args`; an invalid or oversized pattern is ignored
 * rather than treated as a match.
 */
export function matchesSafeCommand({ toolName, args }, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return undefined
  const subject = `${String(toolName ?? '')} ${String(args ?? '')}`.trim()
  if (subject === '') return undefined
  for (const pattern of patterns) {
    const source = String(pattern ?? '')
    if (source === '' || source.length > MAX_PATTERN_LENGTH) continue
    try {
      if (new RegExp(source, 'i').test(subject)) return source
    } catch { /* an unparsable pattern never authorizes anything */ }
  }
  return undefined
}

export function createApprovalResponder({
  bridge,
  state,
  config,
  shouldHandle,
  waitForApproval,
  lookupArgs,
  describeSession,
  notices,
  logger,
  beginNative,
  firstOfNative,
}) {
  return async function respond(req, next) {
    const sessionId = String(req.agent?.session?.id ?? '')
    if (!shouldHandle(sessionId)) return next()

    const requestId = `a:${sessionId}:${String(req.callId ?? Date.now())}`
    const args = await lookupArgs(req.callId, sessionId, req.toolName)
    logger?.info?.(`approval request session=${sessionId} tool=${req.toolName} callId=${String(req.callId)} args=${args === undefined ? 'missing' : 'found'}`)

    // A pattern the user pre-approved needs no card at all; log the match so an
    // over-broad pattern is discoverable after the fact.
    // A missing command excerpt must never authorize anything by matching only
    // the tool name: the whitelist is for known read-only commands, not blind calls.
    const safeHit = typeof args === 'string' && args !== ''
      ? matchesSafeCommand({ toolName: req.toolName, args }, config?.safeCommands)
      : undefined
    if (safeHit !== undefined) {
      logger?.info?.(`approval auto-allowed by safeCommands /${safeHit}/ session=${sessionId} tool=${req.toolName}`)
      return 'allowed-once'
    }

    // The card carries one bounded command excerpt. The previous design pushed the
    // remainder as 「审批参数续 N」 messages, which turned a single decision into up
    // to four chat messages — the noise this rewrite removes. The完整参数 remains
    // available on the web session page, which the card points at.
    const argsChars = Math.max(80, Number(config?.approvalArgsChars) || 800)

    const label = describeSession === undefined ? sessionLabel({ sessionId }) : await describeSession(sessionId)
    const reasonEvidence = typeof req.reason === 'string' ? req.reason.trim() : ''
    if (args === undefined && reasonEvidence.length < 16 && config?.unknownArgsPolicy !== 'ask') {
      logger?.warn?.('approval arguments unavailable; auto-rejected')
      await safeSend(bridge, renderReceipt({
        action: '未生效',
        label,
        reason: reasonEvidence === ''
          ? `读不到 ${req.toolName} 的命令参数，已按拒绝处理（不做盲批）`
          : `读不到命令参数；按原因判断：${reasonEvidence}`,
        next: '需要时请在网页重试这次调用',
      }), relayKey('ab', requestId))
      notices?.push({ id: requestId, requestId, kind: 'approval', sessionId, title: label, preview: `${req.toolName} 自动拒绝`, state: 'done', note: 'auto-rejected' })
      return 'rejected'
    }

    // Native first: an approval card in the web is the fastest path when someone
    // is at the computer; Feishu only takes over when nobody answers in time.
    const native = beginNative?.(next)
    let nativeUsable = native !== undefined
    if (native !== undefined) {
      const first = await firstOfNative(native)
      if (first.kind === 'native') {
        if (SETTLED_DECISIONS.has(first.value)) {
          logger?.info?.(`approval settled on the web before Feishu = ${first.value}`)
          return first.value
        }
        // The web answerer gave up: it can no longer decide this request, so the
        // Feishu card is the only remaining path. A `timeout` leaves it usable.
        logger?.info?.(`web could not answer the approval (${String(first.value)}); bridging to Feishu`)
        nativeUsable = false
      } else if (first.kind === 'gone') {
        nativeUsable = false
      }
    }
    const raceNative = async (promise) => {
      if (!nativeUsable) return { kind: 'feishu', value: await promise }
      return Promise.race([promise.then(value => ({ kind: 'feishu', value })), native])
    }

    const notice = notices?.push({
      id: requestId,
      requestId,
      kind: 'approval',
      sessionId,
      title: label,
      preview: `${req.toolName} ${args === undefined ? reasonEvidence : args}`,
    })
    const fallbackText = renderApproval(req, args, label, argsChars)
    const useCard = config?.interactiveCards !== false
      && typeof bridge.sendCard === 'function'
      && (typeof bridge.cardsUsable !== 'function' || bridge.cardsUsable() !== false)
    const actionBase = { action: 'approval', requestId }
    const command = args === undefined || args === ''
      ? `${req.toolName}（读不到参数，以下原因即为可用证据）`
      : `${req.toolName} ${args}`
    const cardJson = useCard
      ? buildApprovalCard({ label, command, risk: req.reason, argsChars, actionBase })
      : undefined
    let sent
    if (useCard) {
      try {
        sent = await bridge.sendCard(cardJson, relayKey('aa', requestId), { text: fallbackText })
      } catch (error) {
        logger?.warn?.(`approval card send failed: ${String(error)}`)
        sent = await safeSend(bridge, fallbackText, relayKey('aa', requestId))
      }
    } else {
      sent = await safeSend(bridge, fallbackText, relayKey('aa', requestId))
    }
    if (sent === undefined) {
      notices?.complete(requestId, 'failed')
      throw new Error('dsh-feishu-relay could not deliver the approval request to Feishu')
    }
    const messageId = sent?.data?.message_id
    await state.putRequest({ requestId, sessionId, kind: 'approval', callId: req.callId, feishuMessageIds: messageId === undefined ? [] : [messageId] })

    if (req.signal?.aborted) {
      notices?.complete(requestId, 'expired')
      await state.setRequestState(requestId, 'expired')
      return 'cancelled'
    }
    const waitAbort = new AbortController()
    const onRequestAbort = () => waitAbort.abort()
    if (req.signal?.aborted === true) waitAbort.abort()
    else req.signal?.addEventListener('abort', onRequestAbort, { once: true })
    const feishuWait = waitForApproval({ requestId, sessionId, messageId, signal: waitAbort.signal })
    let decision
    let decisionMessageId
    let decisionCard
    try {
      let outcome = await raceNative(feishuWait)
      if (outcome.kind === 'gone') {
        nativeUsable = false
        outcome = await raceNative(feishuWait)
      }
      if (outcome.kind === 'feishu') {
        const settled = normalizeDecision(outcome.value)
        decision = settled.decision
        decisionMessageId = settled.messageId
        decisionCard = settled.card
      } else if (SETTLED_DECISIONS.has(outcome.value)) {
        // A human decided on the web, or the request was withdrawn; retire the phone
        // card so nobody answers twice.
        const cancelled = outcome.value === 'cancelled'
        if (!cancelled && messageId !== undefined) {
          await safeSend(bridge, renderReceipt({
            action: '已处理',
            label,
            reason: '这条已在网页处理',
            next: '无需在飞书重复回复',
          }), relayKey('an', `${requestId}:web`))
        }
        await state.setRequestState(requestId, cancelled ? 'cancelled' : 'answered')
        notices?.complete(requestId, cancelled ? 'expired' : 'done')
        logger?.info?.(`approval settled on the web = ${outcome.value}`)
        return outcome.value
      } else {
        // The web answerer gave up while we were racing it. Feishu is the only path
        // left, so wait on it alone rather than expiring the request immediately.
        logger?.info?.(`web could not answer the approval (${String(outcome.value)}); waiting on Feishu`)
        const settled = normalizeDecision(await feishuWait)
        decision = settled.decision
        decisionMessageId = settled.messageId
        decisionCard = settled.card
      }
    } finally {
      waitAbort.abort()
      req.signal?.removeEventListener('abort', onRequestAbort)
    }
    logger?.info?.(`approval decision ${requestId} = ${String(decision)}`)
    if (decision === 'approve' || decision === 'reject') {
      await state.setRequestState(requestId, 'answered')
      notices?.complete(requestId, 'done')
      // Confirm receipt: a silent approval leaves the person unsure whether the
      // tool is now running or their reply was lost.
      const resultText = decision === 'approve' ? '已批准本次调用（仅这一次）' : '已拒绝本次调用'
      let cardUpdated = false
      if (decisionCard?.token !== undefined && cardJson !== undefined && typeof bridge.updateCard === 'function') {
        try {
          await bridge.updateCard(decisionCard.token, buildResolvedCard(cardJson, resultText))
          cardUpdated = true
        } catch (error) {
          logger?.warn?.(`card update failed: ${String(error)}`)
        }
      }
      if (!cardUpdated) {
        await replySafely(
          bridge,
          decisionMessageId ?? messageId,
          renderReceipt({
            action: '已答复',
            label,
            echo: resultText,
            next: decision === 'approve' ? '继续执行该命令' : '命令不会执行',
          }),
          relayKey('ac', `${requestId}:${decision}`),
        )
      }
      return decision === 'approve' ? 'allowed-once' : 'rejected'
    }
    if (req.signal?.aborted) {
      notices?.complete(requestId, 'expired')
      await state.setRequestState(requestId, 'expired')
      return 'cancelled'
    }
    await state.setRequestState(requestId, 'expired')
    notices?.complete(requestId, 'expired')
    await safeSend(bridge, renderReceipt({
      action: '未生效',
      label,
      reason: '审批已超时，按拒绝处理',
      next: '需要时请重新发起这次调用',
    }), relayKey('at', requestId))
    return 'rejected'
  }
}

export function renderApproval(req, args, label, argsChars = 800) {
  const command = args === undefined || args === ''
    ? `${req.toolName}（读不到参数，以下原因即为可用证据）`
    : `${req.toolName} ${args}`
  return renderApprovalCard({
    label,
    command,
    risk: req.reason,
    argsChars: Math.max(80, Number(argsChars) || 800),
  })
}

async function safeSend(bridge, text, key) {
  try { return await bridge.send(text, key) } catch { return undefined }
}

/**
 * `waitForApproval` returns a bare decision (older callers, tests) or the payload
 * carrying the person's own message id so the receipt can reply to it.
 */
function normalizeDecision(value) {
  if (value !== null && typeof value === 'object') {
    return { decision: value.decision, messageId: value.messageId, card: value.card }
  }
  return { decision: value, messageId: undefined }
}

async function replySafely(bridge, messageId, text, key) {
  if (messageId === undefined) return
  try { await bridge.reply(messageId, text, key) } catch { /* a receipt is best effort */ }
}
