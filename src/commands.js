import { relayKey } from './keys.js'
import { PREFIX, oneLine, renderReceipt, sessionLabel } from './format.js'

const PICK_TTL_MS = 120000

/**
 * Whether a phone message is a relay command or an inline `!!` instruction.
 * Those must never be consumed as an answer to an unquoted pending question.
 */
export function isRelayDirective(text) {
  const value = String(text ?? '').trim()
  return /^\/relay(?:\s|$)/i.test(value) || value.startsWith('!!')
}

export function createInbound({
  state,
  bridge,
  config,
  prompt,
  isArchived,
  sessionExists,
  listSessions,
  overview,
  progressOf,
  running,
  stop,
  logger,
  labelOf,
}) {
  let picker

  const labelFor = async (sessionId) => {
    if (typeof labelOf === 'function') {
      try {
        const resolved = await labelOf(String(sessionId))
        if (typeof resolved === 'string' && resolved !== '') return resolved
      } catch { /* fall through to the short label */ }
    }
    return sessionLabel({ sessionId })
  }

  return async function handle(event, target) {
    const messageId = String(event.message_id ?? '')
    if (!(await state.beginMessage(messageId))) return
    try {
      const text = String(event.content ?? '').trim()
      // Phone-side read-only commands: they answer here instead of being posted
      // into the session as a prompt.
      const command = /^\/relay(?:\s+([a-z]+))?$/i.exec(text)
      if (command !== null) {
        const verb = (command[1] ?? 'status').toLowerCase()
        if ((verb === 'sessions' || verb === 'status') && typeof overview === 'function') {
          await safeReply(bridge, messageId, await overview())
          return
        }
        if (verb === 'progress' && typeof progressOf === 'function') {
          await safeReply(bridge, messageId, await renderProgress(state, running, progressOf))
          return
        }
        if (verb === 'stop' && typeof stop === 'function') {
          const quoted = target ?? await resolveByReply(event, state)
          await safeReply(bridge, messageId, await stopRunning(state, running, stop, quoted?.sessionId))
          return
        }
        await safeReply(bridge, messageId, renderReceipt({
          action: '已处理',
          label: await labelFor(target?.sessionId),
          reason: '手机上只支持 /relay sessions、progress、stop',
          next: '开关值守请在网页端操作',
        }))
        return
      }
      const pending = target ?? await resolveByReply(event, state) ?? takePick(text)
      if (pending === undefined) {
        await askWhichSession(event, bridge, listSessions, (sessions) => { picker = { sessions, at: Date.now() } })
        return
      }
      const sessionId = pending.sessionId
      if (isFinishedMenuReply(pending, text)) {
        const how = pending.state === 'expired' ? '已超时' : pending.state === 'cancelled' ? '已取消' : '已答复'
        await safeReply(bridge, messageId, renderStaleMenuReply({
          request: pending,
          text,
          how,
          stillOpen: listPendingRequests(state),
          now: Date.now(),
          label: await labelFor(sessionId),
        }))
        return
      }
      if (isArchived(sessionId)) {
        await safeReply(bridge, messageId, renderReceipt({
          action: '未生效',
          label: await labelFor(sessionId),
          reason: '该任务已归档',
          next: '换一个会话，或先取消归档',
        }))
        return
      }
      if (!sessionExists(sessionId)) {
        await safeReply(bridge, messageId, renderReceipt({
          action: '未生效',
          label: await labelFor(sessionId),
          reason: '找不到该会话（可能已被删除）',
          next: '发 /relay sessions 查看现有会话',
        }))
        return
      }

      const steer = text.startsWith('!!')
      await prompt({
        requestId: `feishu:${messageId}`,
        sessionId,
        mode: steer ? 'steer' : 'queue',
        text: steer ? text.slice(2).trim() : text,
      })
      await safeReply(bridge, messageId, renderReceipt({
        action: '已投递',
        label: await labelFor(sessionId),
        echo: steer ? text.slice(2).trim() : text,
        next: steer ? '已插入当前轮次执行' : '本轮结束后执行',
      }))
    } catch (error) {
      logger?.warn?.(`[dsh-feishu-relay] inbound failed: ${String(error)}`)
      await safeReply(bridge, messageId, renderReceipt({
        action: '失败',
        label: sessionLabel({ sessionId: target?.sessionId }),
        reason: error instanceof Error ? error.message : String(error),
        next: '请重试一次，或到网页端确认',
      }))
    } finally {
      await state.finishMessage(messageId)
    }
  }

  /** A numbered reply to the "which task?" question, valid for two minutes. */
  function takePick(text) {
    if (picker === undefined) return undefined
    if (Date.now() - picker.at > PICK_TTL_MS) { picker = undefined; return undefined }
    const index = Number(text)
    if (!Number.isInteger(index) || index < 1 || index > picker.sessions.length) return undefined
    const chosen = picker.sessions[index - 1]
    picker = undefined
    return chosen === undefined ? undefined : { sessionId: String(chosen.sessionId) }
  }
}

async function resolveByReply(event, state) {
  const quoted = event.reply_to ?? event.root_id
  if (typeof quoted !== 'string' || quoted === '') return undefined
  // A pending request carries its own session; anything else the relay sent is
  // resolved through the record kept for each outbound message.
  const request = await state.findByFeishuMessage(quoted)
  if (request !== undefined) return request
  const sessionId = await state.findSessionByFeishuMessage?.(quoted)
  if (typeof sessionId === 'string' && sessionId !== '') return { sessionId, state: 'notified' }
  return undefined
}

async function askWhichSession(event, bridge, listSessions, remember) {
  const sessions = (await listSessions().catch(() => [])).filter(item => item.origin !== 'subagent').slice(0, 5)
  remember(sessions)
  const lines = ['要发给哪个任务？', '引用某条消息回复，或回复编号：']
  sessions.forEach((item, index) => {
    const title = oneLine(item.title)
      || oneLine(item?.projections?.values?.title)
      || oneLine(String(item.cwd ?? '').split(/[\\/]/).pop())
      || '会话'
    lines.push(`${index + 1}) ${title} · ${String(item.sessionId).slice(-8)}`)
  })
  await safeReply(bridge, String(event.message_id ?? ''), lines.join('\n'))
}

async function safeReply(bridge, messageId, text) {
  try { await bridge.reply(messageId, text, relayKey('ack', messageId)) } catch { /* ack failure must not fail delivery */ }
}

/**
 * Quoting a finished question/approval and replying with a bare option number
 * looks exactly like an answer, so say why it had no effect instead of quietly
 * forwarding "2" as a prompt.
 */
function isFinishedMenuReply(request, text) {
  if (request.kind !== 'question' && request.kind !== 'approval') return false
  if (request.state === 'pending' || request.state === undefined) return false
  return /^\d+([,，、\s]*\d+)*$/.test(String(text).trim())
}

/** Requests the plugin is still waiting on, newest last. */
export function listPendingRequests(state) {
  let snapshot
  try { snapshot = state?.snapshot?.() } catch { return [] }
  const requests = snapshot?.requests ?? {}
  return Object.values(requests)
    .filter(item => item?.state === 'pending')
    .map(item => ({ kind: item.kind, at: Number(item.at) || 0, sessionId: String(item.sessionId ?? '') }))
    .sort((a, b) => a.at - b.at)
}

function clockOf(ms) {
  const date = new Date(Number(ms) || Date.now())
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * The person quoted a card that is already over and replied with a bare number.
 * Saying only "already handled" leaves them stuck: they cannot see which card is
 * actually waiting, so they answer the wrong one again.
 */
export function renderStaleMenuReply({ request, text, how, stillOpen = [], label }) {
  const kind = request?.kind === 'approval' ? '审批' : '提问'
  const sameSession = stillOpen.filter(item => item.sessionId === String(request?.sessionId ?? ''))
  const others = stillOpen.filter(item => item.sessionId !== String(request?.sessionId ?? ''))
  const latest = sameSession[sameSession.length - 1]
  const next = sameSession.length > 0
    ? `这个会话还有 ${sameSession.length} 条在等（最新 ${clockOf(latest?.at)}），引用最新那条（不是这条）再回复`
    : others.length > 0
      ? `这个会话已经没有待回复，其他会话还有 ${others.length} 条在等（发 /relay sessions 查看）`
      : '当前没有待回复的请求；要下发指令请直接发消息'
  return renderReceipt({
    action: '未生效',
    label: label ?? sessionLabel({ sessionId: request?.sessionId }),
    reason: `这条是 ${clockOf(request?.at)} 那个${kind}（${how}），刚才的「${text}」没有生效`,
    next,
  })
}

async function renderProgress(state, running, progressOf) {
  const ids = (typeof running === 'function' ? running() : [])
    .filter(id => state.isWatched(String(id)))
  if (ids.length === 0) return '当前没有值守会话在运行。发 /relay sessions 看全部值守会话。'
  const lines = [`${PREFIX.progress}${ids.length} 个值守会话在运行`]
  for (const id of ids.slice(0, 5)) {
    lines.push(`· ${String(id).slice(-8)}：${await progressOf(id)}`)
  }
  if (ids.length > 5) lines.push(`…另有 ${ids.length - 5} 个`)
  return lines.join('\n')
}

async function stopRunning(state, running, stop, requestedId) {
  const ids = (typeof running === 'function' ? running() : [])
    .filter(id => typeof state.isWatched === 'function' ? state.isWatched(String(id)) : true)
  if (typeof requestedId === 'string' && requestedId !== '') {
    const id = String(requestedId)
    if (!ids.includes(id)) {
      return `会话 ${id.slice(-8)} 当前没有在运行，无需停止。`
    }
    const ok = await stop(id)
    return ok
      ? `已请求停止 ${id.slice(-8)} 的当前轮次。`
      : `停止 ${id.slice(-8)} 失败，请到网页端处理。`
  }
  if (ids.length === 0) return '当前没有值守会话在运行，无需停止。'
  // Stopping the wrong task is worse than asking again, so an ambiguous target
  // is refused instead of guessed.
  if (ids.length > 1) {
    const list = ids.slice(0, 8).map(id => `· ${String(id).slice(-8)}`).join('\n')
    return `有 ${ids.length} 个值守会话在运行，请引用对应通知再回复 /relay stop：\n${list}`
  }
  const ok = await stop(String(ids[0]))
  return ok
    ? `已请求停止 ${String(ids[0]).slice(-8)} 的当前轮次。`
    : `停止 ${String(ids[0]).slice(-8)} 失败，请到网页端处理。`
}
