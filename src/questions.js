import { parseReply } from './parse.js'
import { relayKey } from './keys.js'
import { renderQuestion as renderQuestionCard, renderReceipt, sessionLabel } from './format.js'
import { buildQuestionCard, buildResolvedCard, canUseQuestionCard } from './cards.js'

export function createQuestionResponder({
  bridge,
  state,
  config,
  shouldHandle,
  waitForAnswer,
  describeSession,
  notices,
  logger,
  beginNative,
  firstOfNative,
    contextTail,
    questionDoc,
}) {
  return async function respond(request, next) {
    if (request.wait?.timed === true) {
      logger?.warn?.('[dsh-feishu-relay] timed ask_user_question is not bridged; leaving it to the client')
      return next()
    }
    if (request.agent === undefined) return next()
    const sessionId = String(request.agent.session?.id ?? '')
    if (!shouldHandle(sessionId)) return next()

    // Native first: when a web client is connected the person sees DSH's own
    // card immediately, and we only bridge to Feishu if nobody answers in time.
    const native = beginNative?.(next)
    let nativeUsable = native !== undefined
    if (native !== undefined) {
      const first = await firstOfNative(native)
      if (first.kind === 'native') {
        if (first.value !== undefined) return first.value
        nativeUsable = false
      } else if (first.kind === 'gone') {
        nativeUsable = false
      }
    }

    const requestId = `q:${sessionId}:${Math.random().toString(36).slice(2, 10)}`
    const answers = []
    const feishuMessageIds = []
    const noticeIds = []
    // Receipts identify the session the same way the card does. Resolved once so a
    // slow projection lookup cannot reorder two receipts of one request.
    const receiptLabel = describeSession === undefined
      ? sessionLabel({ sessionId })
      : (await describeSession(sessionId)) ?? sessionLabel({ sessionId })
    const retries = Math.max(1, Number(config?.answerRetryCount) || 3)
    const answerTimeoutMs = Math.max(0, Number(config?.questionTimeoutMs) || 0)

    const raceNative = async (promise) => {
      if (!nativeUsable) return { kind: 'feishu', value: await promise }
      return Promise.race([promise.then(value => ({ kind: 'feishu', value })), native])
    }

    try {
      for (const question of request.questions) {
        const label = describeSession === undefined ? undefined : await describeSession(sessionId)
        const notice = notices?.push({
          id: `${requestId}:${question.id}`,
          requestId,
          kind: 'question',
          sessionId,
          title: label,
          preview: question.question,
        })
        if (notice !== undefined) noticeIds.push(notice.id)

        const context = contextTail === undefined ? undefined : await contextTail(sessionId).catch(() => undefined)
        // The document holds the full background and every option; the card links to
        // it and keeps only a brief, so the options stay visible on a phone.
        const written = questionDoc === undefined
          ? undefined
          : await questionDoc(sessionId, label, question, context).catch((error) => {
            logger?.warn?.(`[dsh-feishu-relay] question document failed: ${String(error)}`)
            return undefined
          })
        const baseText = renderQuestion(question, label, context, written?.url)
        const useCard = config?.interactiveCards !== false
          && canUseQuestionCard(question)
          && typeof bridge.sendCard === 'function'
          && (typeof bridge.cardsUsable !== 'function' || bridge.cardsUsable() !== false)
        const actionBase = { action: 'question', requestId, questionId: question.id }
        const cardJson = useCard
          ? buildQuestionCard({
            label,
            header: question.header,
            question: question.question,
            detail: question.detail,
            context,
            options: question.options,
            multiSelect: question.multiSelect === true,
            docUrl: written?.url,
            actionBase,
          })
          : undefined
        const sent = useCard
          ? await bridge.sendCard(cardJson, relayKey('q', `${requestId}:${question.id}`), { text: baseText })
          : await bridge.send(baseText, relayKey('q', `${requestId}:${question.id}`))
        const messageId = sent?.data?.message_id
        if (messageId !== undefined) feishuMessageIds.push(messageId)
        await state.putRequest({ requestId, sessionId, kind: 'question', questionIds: [question.id], feishuMessageIds: [...feishuMessageIds] })

        let parsed = null
        let answerMessageId
        let cardAction
        for (let attempt = 0; attempt < retries; attempt += 1) {
          if (request.signal?.aborted === true) throw new Error('question aborted before waiting')
          const attemptAbort = new AbortController()
          const onRequestAbort = () => attemptAbort.abort()
          if (request.signal?.aborted === true) attemptAbort.abort()
          else request.signal?.addEventListener('abort', onRequestAbort, { once: true })
          let outcome
          let timeout
          try {
            const pending = waitForAnswer({
              requestId,
              sessionId,
              questionId: question.id,
              feishuMessageIds: [...feishuMessageIds],
              currentMessageId: messageId,
              optionCount: Array.isArray(question.options) ? question.options.length : 0,
              multiSelect: question.multiSelect === true,
              signal: attemptAbort.signal,
            })
            timeout = answerTimeoutMs > 0 ? timeoutValue(answerTimeoutMs) : undefined
            const waited = timeout !== undefined
              ? Promise.race([pending, timeout.promise])
              : pending
            outcome = await raceNative(waited)
            if (outcome.kind === 'gone') {
              // The web answerer gave up before Feishu was even asked; keep waiting
              // on the same Feishu request instead of failing the question.
              nativeUsable = false
              outcome = await raceNative(waited)
            }
          } finally {
            timeout?.cancel()
            attemptAbort.abort()
            request.signal?.removeEventListener('abort', onRequestAbort)
          }
          if (outcome.kind === 'native') {
            // The web answered first: tell the phone card it is over.
          if (messageId !== undefined) {
            await bridge.reply(messageId, renderReceipt({
              action: '已处理',
              label: receiptLabel,
              reason: '这条已在网页回答',
              next: '无需在飞书重复回复',
            }), relayKey('qn', `${requestId}:web`)).catch(() => {})
          }
            await state.setRequestState(requestId, 'answered')
            notices?.complete(noticeIds, 'done')
            logger?.info?.(`[dsh-feishu-relay] answered ${requestId} on the web`)
            return outcome.value
          }
          const payload = normalizeAnswer(outcome.value)
          answerMessageId = payload.messageId
          cardAction = payload.card
          const reply = payload.text
          if (reply === undefined) {
            if (answerTimeoutMs > 0) throw new Error('no Feishu answer before questionTimeoutMs')
            break
          }
          parsed = parseReply(reply, question)
          if (parsed !== null) break
          await bridge.reply(messageId ?? feishuMessageIds.at(-1), renderReceipt({
            action: '需重答',
            label: receiptLabel,
            echo: reply,
            next: '回复选项序号（例如 1），或直接回复文字',
          }), relayKey('qr', `${requestId}:${attempt}`))
        }
        if (parsed === null) throw new Error('no readable Feishu answer for the question')
        const resultText = `已答复：${describeAnswer(parsed)}`
        let cardUpdated = false
        if (cardAction?.token !== undefined && cardJson !== undefined && typeof bridge.updateCard === 'function') {
          try {
            await bridge.updateCard(cardAction.token, buildResolvedCard(cardJson, resultText))
            cardUpdated = true
          } catch (error) {
            logger?.warn?.(`card update failed: ${String(error)}`)
          }
        }
        // Confirm receipt: without it the phone shows no sign that the answer
        // arrived, and a person away from the desk answers twice or waits.
        if (!cardUpdated) {
          await replySafely(
            bridge,
            answerMessageId ?? messageId ?? feishuMessageIds.at(-1),
            renderReceipt({
              action: '已答复',
              label: receiptLabel,
              echo: describeAnswer(parsed),
              next: '任务继续执行，结束后推【完成】',
            }),
            relayKey('qa', `${requestId}:${question.id}`),
          )
        }
        answers.push(parsed)
      }
    } catch (error) {
      notices?.complete(noticeIds, request.signal?.aborted === true ? 'expired' : 'failed')
      if (request.signal?.aborted === true) await state.setRequestState(requestId, 'expired').catch(() => {})
      throw error
    }

    await state.setRequestState(requestId, 'answered')
    notices?.complete(noticeIds, 'done')
    logger?.info?.(`[dsh-feishu-relay] answered ${requestId} via Feishu`)
    return { answers }
  }
}

export function renderQuestion(question, label, context, docUrl) {
  return renderQuestionCard({
    label,
    header: question.header,
    question: question.question,
    detail: question.detail,
    context,
    options: question.options ?? [],
    multiSelect: question.multiSelect === true,
    docUrl,
  })
}

function timeoutValue(ms) {
  let timer
  const promise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(undefined), Math.max(1, ms))
    if (typeof timer.unref === 'function') timer.unref()
  })
  return {
    promise,
    cancel() { clearTimeout(timer) },
  }
}

/**
 * The answerer may hand back a bare string (older callers, tests) or the payload
 * that carries the person's own message id, which the receipt replies to.
 */
function normalizeAnswer(value) {
  if (value !== null && typeof value === 'object') {
    return { text: value.text, messageId: value.messageId, card: value.card }
  }
  return { text: value, messageId: undefined }
}

/** What the person picked, phrased so the receipt proves the right thing landed. */
function describeAnswer(parsed) {
  const selected = parsed?.selected ?? []
  if (selected.length > 0) return selected.join('、')
  const custom = parsed?.custom
  return custom === undefined || custom === '' ? '（空）' : custom
}

async function replySafely(bridge, messageId, text, key) {
  if (messageId === undefined) return
  try { await bridge.reply(messageId, text, key) } catch { /* a receipt is best effort */ }
}
