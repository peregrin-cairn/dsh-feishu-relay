import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInbound, isRelayDirective, listPendingRequests, renderStaleMenuReply } from '../src/commands.js'
import { createStateStore } from '../src/state.js'

const makeState = () => {
  const requests = {}
  const outbound = {}
  const cursor = new Set()
  return {
    beginMessage: async (id) => { if (cursor.has(id)) return false; cursor.add(id); return true },
    finishMessage: async () => {},
    findByFeishuMessage: async (id) => Object.values(requests).find(r => r.feishuMessageIds.includes(id)),
    findSessionByFeishuMessage: async (id) => outbound[id],
    putRequest: async (r) => { requests[r.requestId] = { ...r, state: 'pending' } },
    setRequestState: async () => {},
    rememberMessage: async (id, sessionId) => { outbound[id] = sessionId },
  }
}

const base = () => ({
  state: makeState(), config: { chatId: 'oc_1', ownerOpenId: 'ou_owner' },
  isArchived: () => false, sessionExists: () => true,
  listSessions: async () => [{ sessionId: 's1', title: '任务一' }],
  logger: {},
})
const event = (over = {}) => ({ chat_id: 'oc_1', sender_id: 'ou_owner', sender_type: 'user', message_id: 'om_new', content: '继续', ...over })

test('引用通知的回复投递到对应会话', async () => {
  const calls = []
  const inbound = createInbound({ ...base(), bridge: { reply: async () => {} }, prompt: async (p) => calls.push(p) })
  await inbound(event({ reply_to: 'om_notify' }), { sessionId: 's1' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, 's1')
  assert.equal(calls[0].mode, 'queue')
})

test('未引用且无唯一待答问题：反问会话编号', async () => {
  const replies = []
  const inbound = createInbound({ ...base(), bridge: { reply: async (mid, text) => replies.push(text) }, prompt: async () => {} })
  await inbound(event(), undefined)
  assert.ok(replies[0].includes('哪个任务'))
})

test('反问会话编号时使用列表行携带的投影标题', async () => {
  const replies = []
  const inbound = createInbound({
    ...base(),
    listSessions: async () => [{
      sessionId: 's1',
      cwd: '/x/proj',
      projections: { kind: 'sequenced', asOfSeq: 1, values: { title: '真实标题' } },
    }],
    bridge: { reply: async (mid, text) => replies.push(text) },
    prompt: async () => {},
  })
  await inbound(event(), undefined)
  assert.ok(replies[0].includes('真实标题'), replies[0])
})

test('引用值守回执的回复投递到该回执的会话', async () => {
  // The watch notice tells the reader to quote it and reply; that card is not a
  // pending request, so it is resolved through the recorded outbound messages.
  const calls = []
  const state = makeState()
  await state.rememberMessage('om_watch', 's1')
  const inbound = createInbound({
    ...base(), state, bridge: { reply: async () => {} }, prompt: async (p) => calls.push(p),
  })
  await inbound(event({ reply_to: 'om_watch' }), undefined)
  assert.equal(calls.length, 1, 'the reply is delivered instead of asking which task')
  assert.equal(calls[0].sessionId, 's1')
})

test('端到端：运行中记录的回执 id 能让后续引用回复定位到会话', async () => {
  // The state store is the ship's real one; only its directory is temporary. This is
  // the path that failed in practice: the notice was sent, its id was not recorded,
  // and the reply produced "要发给哪个任务？" instead of delivering.
  const dir = mkdtempSync(join(tmpdir(), 'relay-e2e-'))
  try {
    const state = createStateStore({ dir })
    await state.load()
    await state.rememberMessage('om_watch_notice', 'session-9')

    const calls = []
    const inbound = createInbound({
      ...base(), state, bridge: { reply: async () => {} }, prompt: async (p) => calls.push(p),
    })
    await inbound(event({ reply_to: 'om_watch_notice', content: '继续' }), undefined)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].sessionId, 'session-9')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('steer 前缀切换投递模式', async () => {
  const calls = []
  const inbound = createInbound({ ...base(), bridge: { reply: async () => {} }, prompt: async (p) => calls.push(p) })
  await inbound(event({ content: '!!先停一下', reply_to: 'om_notify' }), { sessionId: 's1' })
  assert.equal(calls[0].mode, 'steer')
  assert.equal(calls[0].text, '先停一下')
})

test('归档会话拒绝投递', async () => {
  const replies = []
  const inbound = createInbound({ ...base(), isArchived: () => true, bridge: { reply: async (mid, text) => replies.push(text) }, prompt: async () => { throw new Error('should not prompt') } })
  await inbound(event({ reply_to: 'om_notify' }), { sessionId: 's1' })
  assert.ok(replies[0].includes('归档'))
})

test('numeric reply after listing routes to the chosen session', async () => {
  const calls = []
  const inbound = createInbound({ ...base(), bridge: { reply: async () => {} }, prompt: async (p) => calls.push(p) })
  await inbound(event({ message_id: 'om_ask', content: '继续' }), undefined)
  await inbound(event({ message_id: 'om_pick', content: '1' }), undefined)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, 's1')
})

test('listPendingRequests 只取 pending 并按时间排序', () => {
  const state = {
    snapshot: () => ({
      requests: {
        a: { state: 'pending', kind: 'question', at: 200, sessionId: 's1' },
        b: { state: 'answered', kind: 'question', at: 300, sessionId: 's1' },
        c: { state: 'pending', kind: 'approval', at: 100, sessionId: 's2' },
      },
    }),
  }
  assert.deepEqual(listPendingRequests(state).map(item => item.kind), ['approval', 'question'])
})

test('引用旧卡且同会话仍有待回复时，指出最新那条', () => {
  const text = renderStaleMenuReply({
    request: { kind: 'approval', state: 'expired', at: new Date(2026, 11, 2, 20, 43).getTime(), sessionId: 's1' },
    text: '1',
    how: '已超时',
    stillOpen: [{ kind: 'question', at: new Date(2026, 11, 2, 21, 1).getTime(), sessionId: 's1' }],
  })
  assert.ok(text.includes('20:43'))
  assert.ok(text.includes('21:01'))
  assert.ok(text.includes('引用最新那条'))
})

test('引用旧卡且已无待回复时，说明当前已清空', () => {
  const text = renderStaleMenuReply({
    request: { kind: 'question', state: 'answered', at: 0, sessionId: 's1' },
    text: '2',
    how: '已答复',
    stillOpen: [{ kind: 'question', at: 1, sessionId: 's2' }],
  })
  assert.ok(text.includes('这个会话已经没有待回复'))
  assert.ok(text.includes('其他会话还有 1 条'))
})

test('/relay stop 引用通知时停止对应值守会话', async () => {
  const stopped = []
  const state = makeState()
  await state.putRequest({ requestId: 'r1', sessionId: 's1', kind: 'question', feishuMessageIds: ['om_q1'] })
  const inbound = createInbound({
    ...base(), state, bridge: { reply: async () => {} },
    prompt: async () => {},
    running: () => ['s1', 's2'],
    stop: async (id) => { stopped.push(id); return true },
  })
  await inbound(event({ content: '/relay stop', reply_to: 'om_q1' }), undefined)
  assert.deepEqual(stopped, ['s1'])
})

test('手机命令与 !! 指令不被当作未引用提问答案', () => {
  assert.equal(isRelayDirective('/relay sessions'), true)
  assert.equal(isRelayDirective('  /relay stop'), true)
  assert.equal(isRelayDirective('!!先停一下'), true)
  assert.equal(isRelayDirective('选项 1'), false)
})
