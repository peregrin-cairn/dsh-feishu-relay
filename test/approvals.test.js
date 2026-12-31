import test from 'node:test'
import assert from 'node:assert/strict'
import { createApprovalResponder, matchesSafeCommand } from '../src/approvals.js'

const store = () => ({ putRequest: async () => {}, setRequestState: async () => {}, beginMessage: async () => true, finishMessage: async () => {} })
const agent = { session: { id: 's1' } }

test('未值守会话交给网页', async () => {
  const responder = createApprovalResponder({ shouldHandle: () => false, bridge: {}, state: store(), config: {}, lookupArgs: async () => 'rm -rf', waitForApproval: async () => 'approve' })
  assert.equal(await responder({ agent, toolName: 'bash', callId: 'c1' }, async () => 'allowed-once'), 'allowed-once')
})

test('matchesSafeCommand 命中只读命令时返回命中的模式', () => {
  const hit = matchesSafeCommand({ toolName: 'pwsh', args: '{"command":"git status --short"}' }, ['git status', '^README'])
  assert.equal(hit, 'git status')
})

test('matchesSafeCommand 默认不命中，且非法正则不授权', () => {
  assert.equal(matchesSafeCommand({ toolName: 'pwsh', args: 'rm -rf /' }, []), undefined)
  assert.equal(matchesSafeCommand({ toolName: 'pwsh', args: 'rm -rf /' }, ['([unclosed']), undefined)
  assert.equal(matchesSafeCommand({ toolName: 'pwsh', args: 'echo ok' }, ['x'.repeat(300)]), undefined)
})

test('白名单命中的审批不推飞书', async () => {
  let sent = 0
  const responder = createApprovalResponder({
    shouldHandle: () => true,
    bridge: { send: async () => { sent += 1; return { data: { message_id: 'om_x' } } } },
    state: store(),
    config: { safeCommands: ['git status'] },
    lookupArgs: async () => '{"command":"git status"}',
    waitForApproval: async () => 'reject',
  })
  assert.equal(await responder({ agent, toolName: 'pwsh', callId: 'c9' }, async () => 'ask'), 'allowed-once')
  assert.equal(sent, 0)
})

test('参数可得：展示后按回复放行', async () => {
  const sent = []
  const bridge = { send: async (text) => { sent.push(text); return { data: { message_id: 'om_1' } } } }
  const responder = createApprovalResponder({ shouldHandle: () => true, bridge, state: store(), config: {}, lookupArgs: async () => 'rm -rf build', waitForApproval: async () => 'approve' })
  assert.equal(await responder({ agent, toolName: 'bash', callId: 'c1', reason: '清理' }, async () => 'x'), 'allowed-once')
  assert.ok(sent[0].includes('rm -rf build'))
})

test('飞书批准后回执确认，并引用用户那条消息', async () => {
  const replies = []
  const bridge = {
    send: async () => ({ data: { message_id: 'om_card' } }),
    reply: async (messageId, text) => { replies.push({ messageId, text }); return {} },
  }
  const responder = createApprovalResponder({
    shouldHandle: () => true, bridge, state: store(), config: {},
    lookupArgs: async () => '{"command":"ls"}',
    waitForApproval: async () => ({ decision: 'approve', messageId: 'om_user' }),
  })
  assert.equal(await responder({ agent, toolName: 'pwsh', callId: 'c1', reason: '查看' }, async () => 'x'), 'allowed-once')
  assert.equal(replies.length, 1)
  assert.equal(replies[0].messageId, 'om_user')
  assert.ok(replies[0].text.includes('批准'))
})

test('飞书拒绝后回执确认', async () => {
  const replies = []
  const bridge = {
    send: async () => ({ data: { message_id: 'om_card' } }),
    reply: async (messageId, text) => { replies.push({ messageId, text }); return {} },
  }
  const responder = createApprovalResponder({
    shouldHandle: () => true, bridge, state: store(), config: {},
    lookupArgs: async () => '{"command":"ls"}',
    waitForApproval: async () => ({ decision: 'reject', messageId: 'om_user2' }),
  })
  assert.equal(await responder({ agent, toolName: 'pwsh', callId: 'c1', reason: '查看' }, async () => 'x'), 'rejected')
  assert.equal(replies[0].messageId, 'om_user2')
  assert.ok(replies[0].text.includes('拒绝'))
})

test('参数不可得：直接拒绝且不发可批准消息', async () => {
  const sent = []
  const bridge = { send: async (text) => { sent.push(text); return { data: { message_id: 'om_1' } } } }
  const responder = createApprovalResponder({ shouldHandle: () => true, bridge, state: store(), config: {}, lookupArgs: async () => undefined, waitForApproval: async () => 'approve' })
  assert.equal(await responder({ agent, toolName: 'bash', callId: 'c1' }, async () => 'x'), 'rejected')
  assert.ok(sent.every(text => !text.includes('1 批准')))
})

test('send failure surfaces instead of waiting', async () => {
  const bridge = { send: async () => { throw new Error('boom') } }
  const responder = createApprovalResponder({ shouldHandle: () => true, bridge, state: store(), config: {}, lookupArgs: async () => 'cmd', waitForApproval: async () => undefined, describeSession: async () => 'T' })
  await assert.rejects(() => responder({ agent, toolName: 'bash', callId: 'c1' }, async () => 'x'), /deliver/)
})

test('reason doubles as evidence when arguments are missing', async () => {
  const sent = []
  const bridge = { send: async (text) => { sent.push(text); return { data: { message_id: 'om_1' } } } }
  const responder = createApprovalResponder({
    shouldHandle: () => true, bridge, state: store(), config: {},
    lookupArgs: async () => undefined,
    waitForApproval: async () => 'approve',
    describeSession: async () => 'T',
  })
  const reason = 'escalate sandbox to danger-full-access: plugin_manager {"action":"set_plugin","target":"x"}'
  assert.equal(await responder({ agent, toolName: 'plugin_manager', callId: 'c1', reason }, async () => 'x'), 'allowed-once')
  assert.ok(sent[0].includes('set_plugin'))
})

test('超时或取消：rejected / cancelled', async () => {
  const bridge = { send: async () => ({ data: { message_id: 'om_1' } }) }
  const timeout = createApprovalResponder({ shouldHandle: () => true, bridge, state: store(), config: {}, lookupArgs: async () => 'cmd', waitForApproval: async () => undefined })
  assert.equal(await timeout({ agent, toolName: 'bash', callId: 'c1' }, async () => 'x'), 'rejected')
  const aborted = new AbortController()
  aborted.abort()
  const cancelled = createApprovalResponder({ shouldHandle: () => true, bridge, state: store(), config: {}, lookupArgs: async () => 'cmd', waitForApproval: async () => undefined })
  assert.equal(await cancelled({ agent, toolName: 'bash', callId: 'c1', signal: aborted.signal }, async () => 'x'), 'cancelled')
})

/** Records every lifecycle write so a test can assert what the request became. */
const recordingStore = () => {
  const states = []
  return { states, putRequest: async () => {}, setRequestState: async (_id, value) => { states.push(value) }, beginMessage: async () => true, finishMessage: async () => {} }
}

test('网页答复器不可用时改等飞书，而不是直接判超时', async () => {
  // Regression: `unavailable` used to fall through the outcome whitelist and expire
  // the request while the Feishu card was still waiting to be answered.
  const state = recordingStore()
  const responder = createApprovalResponder({
    shouldHandle: () => true,
    bridge: { send: async () => ({ data: { message_id: 'om_1' } }) },
    state,
    config: {},
    lookupArgs: async () => 'cmd',
    beginNative: () => Promise.resolve('unavailable'),
    firstOfNative: async () => ({ kind: 'native', value: 'unavailable' }),
    waitForApproval: async () => 'approve',
  })
  assert.equal(await responder({ agent, toolName: 'bash', callId: 'c1' }, async () => 'x'), 'allowed-once')
  assert.deepEqual(state.states, ['answered'])
})

test('网页取消：返回 cancelled 并记成 cancelled，不发卡片也不说超时', async () => {
  const sent = []
  const state = recordingStore()
  const responder = createApprovalResponder({
    shouldHandle: () => true,
    bridge: { send: async (text) => { sent.push(text); return { data: { message_id: 'om_1' } } } },
    state,
    config: {},
    lookupArgs: async () => 'cmd',
    beginNative: () => Promise.resolve('cancelled'),
    firstOfNative: async () => ({ kind: 'native', value: 'cancelled' }),
    waitForApproval: async () => 'approve',
  })
  assert.equal(await responder({ agent, toolName: 'bash', callId: 'c1' }, async () => 'x'), 'cancelled')
  assert.deepEqual(state.states, [])
  assert.deepEqual(sent, [])
})

test('超长参数只发一张卡：正文被截断，不再逐条续发参数消息', async () => {
  const sent = []
  const bridge = { send: async (text) => { sent.push(text); return { data: { message_id: 'om_1' } } } }
  const args = 'x'.repeat(80 + 3000 * 3 + 500)
  const responder = createApprovalResponder({
    shouldHandle: () => true, bridge, state: store(), config: { approvalArgsChars: 120 },
    lookupArgs: async () => args, waitForApproval: async () => 'reject',
  })
  assert.equal(await responder({ agent, toolName: 'bash', callId: 'c1' }, async () => 'x'), 'rejected')

  // Exactly one message: the card (plus its receipt reply, which is not a send).
  assert.equal(sent.length, 1, sent.join('\n---\n'))
  assert.ok(sent[0].startsWith('【审批 · 需你确认】'), sent[0])
  assert.ok(!sent.some(text => text.startsWith('【审批参数续')), 'continuation messages should be gone')
  // The excerpt is bounded, so the card stays readable on a phone.
  const commandLine = sent[0].split('\n').find((line) => line.startsWith('命令：'))
  assert.ok(commandLine !== undefined, sent[0])
  assert.ok(commandLine.length <= 130, String(commandLine.length))
  assert.ok(commandLine.endsWith('…'), commandLine)
})

test('safeCommands 命中时不启动 native 回答器', async () => {
  let nativeCalls = 0
  const responder = createApprovalResponder({
    shouldHandle: () => true,
    bridge: { send: async () => ({ data: { message_id: 'om_1' } }) },
    state: store(),
    config: { safeCommands: ['git status'] },
    lookupArgs: async () => '{"command":"git status"}',
    beginNative: () => { nativeCalls += 1; return Promise.resolve('allowed-once') },
    firstOfNative: async () => ({ kind: 'native', value: 'allowed-once' }),
    waitForApproval: async () => 'reject',
  })
  assert.equal(await responder({ agent, toolName: 'pwsh', callId: 'c1' }, async () => 'ask'), 'allowed-once')
  assert.equal(nativeCalls, 0)
})

test('参数不可读时即使白名单只匹配工具名也不放行', async () => {
  const sent = []
  const responder = createApprovalResponder({
    shouldHandle: () => true,
    bridge: { send: async (text) => { sent.push(text); return { data: { message_id: 'om_1' } } } },
    state: store(),
    config: { safeCommands: ['^pwsh\\b'] },
    lookupArgs: async () => undefined,
    waitForApproval: async () => 'approve',
  })
  const out = await responder({ agent, toolName: 'pwsh', callId: 'c1' }, async () => 'x')
  assert.equal(out, 'rejected')
  assert.ok(sent.every(text => !text.includes('1 批准')))
})

test('审批卡按钮回答后更新卡片，更新失败回退文本回执', async () => {
  const sentCards = []
  const updated = []
  const replies = []
  const bridge = {
    sendCard: async (card) => { sentCards.push(card); return { data: { message_id: 'om_card' } } },
    updateCard: async (token, card) => { updated.push({ token, card }); throw new Error('token expired') },
    reply: async (mid, text) => { replies.push({ mid, text }); return {} },
    send: async () => ({ data: { message_id: 'om_x' } }),
  }
  const responder = createApprovalResponder({
    shouldHandle: () => true, bridge, state: store(), config: { interactiveCards: true },
    lookupArgs: async () => '{"command":"ls"}',
    waitForApproval: async () => ({ decision: 'approve', messageId: undefined, card: { token: 'tok_1', messageId: 'om_card' } }),
  })
  assert.equal(await responder({ agent, toolName: 'pwsh', callId: 'c1', reason: '查看' }, async () => 'x'), 'allowed-once')
  assert.equal(sentCards.length, 1)
  assert.equal(sentCards[0].schema, '2.0')
  assert.equal(updated.length, 1)
  assert.equal(replies.length, 1)
})

test('卡片回调不可用时审批降级为纯文本卡', async () => {
  const sent = []
  const bridge = {
    cardsUsable: () => false,
    sendCard: async (card) => { sent.push(['card', card]); return { data: { message_id: 'om_card' } } },
    send: async (text) => { sent.push(['text', text]); return { data: { message_id: 'om_text' } } },
    reply: async () => ({}),
  }
  const responder = createApprovalResponder({
    shouldHandle: () => true, bridge, state: store(), config: { interactiveCards: true },
    lookupArgs: async () => '{"command":"ls"}',
    waitForApproval: async () => 'approve',
  })
  assert.equal(await responder({ agent, toolName: 'pwsh', callId: 'c1', reason: '查看' }, async () => 'x'), 'allowed-once')
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'text')
  assert.equal(typeof sent[0][1], 'string')
})
