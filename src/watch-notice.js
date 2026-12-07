/**
 * The one message a watch-state change sends to Feishu.
 *
 * Turning the relay on is the last moment the person is still at the desk, so it
 * is also the only cheap chance to prove that the channel really works and to
 * teach the phone-side commands. Turning it off deserves the same receipt for the
 * opposite reason: without one, nobody can tell whether a silent session is
 * meant to be quiet or is broken.
 *
 * Pure on purpose — the caller owns title lookup, pending counts and delivery, so
 * this can be asserted without a DSH runtime.
 */

/** Longest line this notice may produce; the card is read on a phone. */
export const WATCH_NOTICE_MAX_LINE = 80

/** Longest session name shown in the header, so one long title cannot wrap the card. */
export const WATCH_NOTICE_TITLE_MAX = 40

function nameOf(title) {
  const value = typeof title === 'string' ? title.trim() : ''
  if (value === '') return '本会话'
  return value.length > WATCH_NOTICE_TITLE_MAX ? `${value.slice(0, WATCH_NOTICE_TITLE_MAX - 1)}…` : value
}

/**
 * @param watched - true for the "on" receipt, false for the "off" one.
 * @param channelReady - whether the lark-cli event channel is live right now.
 * @param pendingCount - questions/approvals already waiting for this session.
 * @param bridgeUnwatched - the `bridgeUnwatched` setting, quoted only when off.
 * @returns the message body, without a trailing newline.
 */
export function renderWatchNotice({ title, watched, channelReady = false, pendingCount = 0, bridgeUnwatched = true }) {
  const name = nameOf(title)
  const waiting = Math.max(0, Math.trunc(Number(pendingCount) || 0))
  if (watched) {
    return [
      `【值守】${name} · 已开启`,
      `通道 ${channelReady ? 'ready' : '未就绪'} · 待回复 ${waiting}`,
      '• 提问与审批将推到这里，网页不再弹卡片',
      '• 命令：/relay sessions · progress · stop',
      '引用本条回复可下发指令（!! 开头 = 插入当前轮次）',
    ].join('\n')
  }
  return [
    `【值守】${name} · 已关闭`,
    '• 提问与审批交回网页原生卡片',
    bridgeUnwatched === false
      ? '• 未值守会话不再接管（bridgeUnwatched=false）'
      : '• 网页不在线时仍会接管',
  ].join('\n')
}

/** Whether every line stays inside the phone-friendly budget. */
export function isCompactNotice(text) {
  return String(text)
    .split('\n')
    .every(line => line.length <= WATCH_NOTICE_MAX_LINE)
}
