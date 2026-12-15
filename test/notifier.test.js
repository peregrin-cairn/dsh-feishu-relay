import test from 'node:test'
import assert from 'node:assert/strict'
import { createNotifier } from '../src/notifier.js'

const sessions = [{ sessionId: 's1', origin: undefined }, { sessionId: 'sub', origin: 'subagent' }]
const state = { putRequest: async () => {}, setRequestState: async () => {} }
const base = {
  bridge: { send: async () => ({}) },
  state,
  isWatched: () => true,
  config: { notifyOnTurnEnd: true },
  listSessions: async () => sessions,
  now: () => 1_000_000,
}

test('轮次结束用 compose 产出的固定格式发一条，而不是自己拼原文', async () => {
  const sent = []
  let composeCalls = 0
  const n = createNotifier({
    ...base,
    bridge: { send: async (text) => { sent.push(text); return {} } },
    compose: async (sessionId, error) => {
      composeCalls += 1
      assert.equal(sessionId, 's1')
      assert.equal(error, undefined)
      return '【完成】t · 12345678\n• 完成了第一阶段'
    },
  })
  await n.handleStatus('s1', true)
  await n.handleStatus('s1', false)
  assert.equal(composeCalls, 1)
  assert.equal(sent.length, 1)
  assert.ok(sent[0].startsWith('【完成】'), sent[0])
  assert.ok(sent[0].includes('完成了第一阶段'), sent[0])
})

test('compose 抛错时仍发一条最小头部，不静默丢通知', async () => {
  const sent = []
  const n = createNotifier({
    ...base,
    bridge: { send: async (text) => { sent.push(text); return {} } },
    compose: async () => { throw new Error('boom') },
  })
  await n.handleStatus('s1', false)
  assert.equal(sent.length, 1)
  assert.ok(sent[0].startsWith('【完成】'), sent[0])
})

test('报错走 compose 的 error 参数，并带【失败】头部', async () => {
  const sent = []
  const n = createNotifier({
    ...base,
    bridge: { send: async (text) => { sent.push(text); return {} } },
    compose: async (_sessionId, error) => `【失败】k · 12345678\n原因：${String(error)}`,
  })
  await n.handleError('s1', 'check:p3 409')
  await n.handleStatus('s1', false)
  assert.equal(sent.length, 1)
  assert.ok(sent[0].startsWith('【失败】'), sent[0])
  assert.ok(sent[0].includes('check:p3 409'), sent[0])
})

test('未值守会话不发通知', async () => {
  const sent = []
  const n = createNotifier({
    ...base,
    isWatched: () => false,
    bridge: { send: async (text) => { sent.push(text); return {} } },
    compose: async () => '【完成】x',
  })
  await n.handleStatus('s1', false)
  assert.deepEqual(sent, [])
})

test('子代理会话不发通知', async () => {
  const sent = []
  const n = createNotifier({
    ...base,
    bridge: { send: async (text) => { sent.push(text); return {} } },
    compose: async () => '【完成】x',
  })
  await n.handleStatus('sub', false)
  assert.deepEqual(sent, [])
})

test('notifyOnTurnEnd=false 时不发结束通知', async () => {
  const sent = []
  const n = createNotifier({
    ...base,
    config: { notifyOnTurnEnd: false },
    bridge: { send: async (text) => { sent.push(text); return {} } },
    compose: async () => '【完成】x',
  })
  await n.handleStatus('s1', false)
  assert.deepEqual(sent, [])
})

test('通知被跳过时错误不会挂到下一轮', async () => {
  const errors = []
  let watched = false
  const n = createNotifier({
    ...base,
    isWatched: () => watched,
    config: { notifyOnTurnEnd: true, notifyDedupeMs: 0 },
    bridge: { send: async () => ({}) },
    compose: async (_sessionId, error) => { errors.push(error); return '【完成】x' },
  })
  await n.handleError('s1', 'boom')
  await n.handleStatus('s1', false)
  watched = true
  await n.handleStatus('s1', false)
  assert.deepEqual(errors, [undefined])
})

test('通知 compose 收到调用方传入的轮次元数据', async () => {
  let seen
  const n = createNotifier({
    ...base,
    bridge: { send: async () => ({}) },
    compose: async (_sessionId, _error, meta) => { seen = meta; return '【完成】x' },
  })
  await n.handleStatus('s1', false, { startedAt: 123 })
  assert.deepEqual(seen, { startedAt: 123 })
})

test('去重窗口内不重复发', async () => {
  const sent = []
  let clock = 1_000_000
  const n = createNotifier({
    ...base,
    now: () => clock,
    config: { notifyOnTurnEnd: true, notifyDedupeMs: 10_000 },
    bridge: { send: async (text) => { sent.push(text); return {} } },
    compose: async () => '【完成】x',
  })
  await n.handleStatus('s1', false)
  clock += 1000
  await n.handleStatus('s1', false)
  assert.equal(sent.length, 1)
  clock += 20_000
  await n.handleStatus('s1', false)
  assert.equal(sent.length, 2)
})

test('有 sendMarkdown 时走 markdown，链接才可点', async () => {
  const calls = []
  const n = createNotifier({
    ...base,
    bridge: {
      send: async () => { calls.push('text'); return {} },
      sendMarkdown: async () => { calls.push('markdown'); return {} },
    },
    compose: async () => '【完成】t · 12345678\n详情：https://example.com/docx/x',
  })
  await n.handleStatus('s1', false)
  assert.deepEqual(calls, ['markdown'])
})

test('没有 sendMarkdown 时退回纯文本，不因此丢通知', async () => {
  const calls = []
  const n = createNotifier({
    ...base,
    bridge: { send: async () => { calls.push('text'); return {} } },
    compose: async () => '【完成】t · 12345678',
  })
  await n.handleStatus('s1', false)
  assert.deepEqual(calls, ['text'])
})
