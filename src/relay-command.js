import { PREFIX } from './format.js'
import { relayKey } from './keys.js'

/** Builds the web-side `/relay on|off|status|test` command handler. */
export function createRelayCommand({ state, notices, bridge, labelOf, announceWatchChange, settings }) {
  return async function handleRelayCommand({ agent, rawInput }) {
    const sessionId = String(agent.session?.id ?? '')
    const verb = String(rawInput ?? '').trim().toLowerCase()
    if (verb === 'on') {
      // Repeating `/relay on` on an already-watched session must not send a
      // second receipt: the phone already has the confirmation.
      if (state.isWatched(sessionId)) {
        return { kind: 'success', text: '本会话已处于飞书值守。' }
      }
      await state.watch(sessionId)
      // Turning the relay on is also a web status bar wake-up: pick up every
      // still-pending request so the page shows what is already waiting.
      notices.restore(state.snapshot().requests, settings.maxPendingAgeMs ?? 900000)
      const failed = await announceWatchChange(sessionId, true)
      return {
        kind: 'success',
        text: failed === undefined
          ? '本会话已开启飞书值守：提问与审批将走飞书（网页不再弹卡片）。'
          : `已开启飞书值守，但飞书通知发送失败：${failed}`,
      }
    }
    if (verb === 'off') {
      if (!state.isWatched(sessionId)) {
        return { kind: 'success', text: '本会话本就未开启飞书值守。' }
      }
      await state.unwatch(sessionId)
      const failed = await announceWatchChange(sessionId, false)
      return {
        kind: 'success',
        text: failed === undefined ? '本会话已关闭飞书值守。' : `已关闭飞书值守，但飞书通知发送失败：${failed}`,
      }
    }
    if (verb === 'test') {
      try {
        const sent = await bridge.send(`${PREFIX.watch}连通性测试 · ${await labelOf(sessionId)}\n收到这条说明发送链路正常。`, relayKey('t', `${sessionId}:${String(Date.now())}`))
        // The test card is quoted to answer it, exactly like the watch notice.
        await state.rememberMessage(sent?.data?.message_id, sessionId).catch(() => {})
        return { kind: 'success', text: '已发送测试消息到飞书。' }
      } catch (error) {
        return { kind: 'error', text: `发送失败：${error instanceof Error ? error.message : String(error)}` }
      }
    }
    if (verb === '' || verb === 'status') {
      const watched = state.isWatched(sessionId)
      return { kind: 'success', text: `${watched ? '本会话处于飞书值守。' : '本会话未开启飞书值守。'}（通道：${bridge.isReady() ? 'ready' : 'not-ready'}）` }
    }
    return { kind: 'error', text: '用法：/relay on | off | status | test' }
  }
}
