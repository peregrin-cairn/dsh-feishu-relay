import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WATCH_NOTICE_MAX_LINE,
  WATCH_NOTICE_TITLE_MAX,
  isCompactNotice,
  renderWatchNotice,
} from '../src/watch-notice.js'

test('开启值守发一条带会话名、通道与待回复数的回执', () => {
  const text = renderWatchNotice({
    title: 'start-mate@0.4',
    watched: true,
    channelReady: true,
    pendingCount: 3,
  })
  assert.ok(text.startsWith('【值守】start-mate@0.4 · 已开启'), text)
  assert.ok(text.includes('通道 ready · 待回复 3'), text)
  // 手机侧唯一需要的两条信息：开关后的行为 + 可用命令。
  assert.ok(text.includes('提问与审批将推到这里'), text)
  assert.ok(text.includes('/relay sessions'), text)
  assert.ok(isCompactNotice(text), `line exceeded ${WATCH_NOTICE_MAX_LINE}: ${text}`)
})

test('通道未就绪时如实写「未就绪」，不假装已连通', () => {
  const text = renderWatchNotice({ title: 't', watched: true, channelReady: false })
  assert.ok(text.includes('通道 未就绪 · 待回复 0'), text)
})

test('关闭值守说明后续行为，并随 bridgeUnwatched 变化', () => {
  const fallback = renderWatchNotice({ title: 't', watched: false, bridgeUnwatched: true })
  assert.ok(fallback.startsWith('【值守】t · 已关闭'), fallback)
  assert.ok(fallback.includes('网页不在线时仍会接管'), fallback)

  const strict = renderWatchNotice({ title: 't', watched: false, bridgeUnwatched: false })
  assert.ok(strict.includes('未值守会话不再接管'), strict)
  assert.ok(!strict.includes('仍会接管'), strict)
})

test('缺标题与会话名过长都不会撑破单行预算', () => {
  const unnamed = renderWatchNotice({ title: '   ', watched: true, channelReady: true })
  assert.ok(unnamed.startsWith('【值守】本会话 · 已开启'), unnamed)

  const long = renderWatchNotice({ title: 'a'.repeat(200), watched: true, channelReady: true })
  assert.ok(isCompactNotice(long), `line exceeded ${WATCH_NOTICE_MAX_LINE}: ${long}`)
  const header = long.split('\n')[0]
  assert.ok(header.includes('…'), header)
  assert.ok(header.length <= WATCH_NOTICE_MAX_LINE, header)
  assert.ok(!long.includes('a'.repeat(WATCH_NOTICE_TITLE_MAX + 1)), 'title was not truncated')
})

test('待回复数非法时收敛到 0，不输出 NaN', () => {
  for (const pendingCount of [undefined, null, 'x', -5, 2.9]) {
    const text = renderWatchNotice({ title: 't', watched: true, pendingCount })
    assert.ok(!text.includes('NaN'), text)
    assert.ok(!text.includes('待回复 -'), text)
  }
  assert.ok(renderWatchNotice({ title: 't', watched: true, pendingCount: 2.9 }).includes('待回复 2'))
})
