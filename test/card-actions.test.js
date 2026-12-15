import test from 'node:test'
import assert from 'node:assert/strict'
import { createCardActionHandler } from '../src/card-actions.js'

const config = { ownerOpenId: 'ou_owner' }
const approvalAction = JSON.stringify({
  kind: 'dsh-feishu-relay', action: 'approval', requestId: 'a:s1:c1', decision: 'approve',
})
const questionAction = (optionIndex) => JSON.stringify({
  kind: 'dsh-feishu-relay', action: 'question', requestId: 'q:s1:r1', questionId: 'q1', optionIndex,
})
const event = (over = {}) => ({
  type: 'card.action.trigger',
  operator_id: 'ou_owner',
  message_id: 'om_1',
  event_id: `ev_${Math.random()}`,
  token: 'tok_1',
  action_value: approvalAction,
  ...over,
})

test('审批按钮回调结算 waiter 并携带卡片 token', () => {
  const resolved = []
  const waits = new Map([['a:s1:c1', {
    kind: 'approval', messageIds: ['om_1'], currentMessageId: 'om_1',
    resolve: (value) => resolved.push(value),
  }]])
  const handler = createCardActionHandler({ waits, bridge: {}, config, logger: {} })
  assert.equal(handler(event()), true)
  assert.equal(waits.has('a:s1:c1'), false)
  assert.deepEqual(resolved, [{ text: '1', messageId: undefined, card: { token: 'tok_1', messageId: 'om_1' } }])
})

test('非 owner 回调被忽略', () => {
  const waits = new Map([['a:s1:c1', {
    kind: 'approval', messageIds: ['om_1'], currentMessageId: 'om_1', resolve: () => {},
  }]])
  const handler = createCardActionHandler({ waits, bridge: {}, config, logger: {} })
  assert.equal(handler(event({ operator_id: 'ou_other' })), false)
  assert.equal(waits.has('a:s1:c1'), true)
})

test('同一 event_id 只处理一次', () => {
  let resolved = 0
  const waits = new Map([['a:s1:c1', {
    kind: 'approval', messageIds: ['om_1'], currentMessageId: 'om_1', resolve: () => { resolved += 1 },
  }]])
  const handler = createCardActionHandler({ waits, bridge: {}, config, logger: {} })
  const duplicate = event({ event_id: 'ev_same' })
  handler(duplicate)
  handler(duplicate)
  assert.equal(resolved, 1)
})

test('旧题卡不结算当前 waiter', async () => {
  const replies = []
  const waits = new Map([['q:s1:r1', {
    kind: 'question', questionId: 'q1', optionCount: 2,
    messageIds: ['om_old', 'om_new'], currentMessageId: 'om_new', resolve: () => {},
  }]])
  const handler = createCardActionHandler({
    waits,
    bridge: { reply: async (messageId, text) => { replies.push({ messageId, text }) } },
    config,
    logger: {},
  })
  handler(event({ message_id: 'om_old', action_value: questionAction(0) }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(waits.has('q:s1:r1'), true)
  assert.equal(replies.length, 1)
  assert.ok(replies[0].text.includes('最新'))
})

test('单选题按钮产出 1-based 选项文本；越界选项被忽略', () => {
  const resolved = []
  const waits = new Map([['q:s1:r1', {
    kind: 'question', questionId: 'q1', optionCount: 2,
    messageIds: ['om_1'], currentMessageId: 'om_1', resolve: (value) => resolved.push(value),
  }]])
  const handler = createCardActionHandler({ waits, bridge: {}, config, logger: {} })
  handler(event({ action_value: questionAction(5) }))
  assert.equal(waits.has('q:s1:r1'), true)
  handler(event({ action_value: questionAction(1) }))
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].text, '2')
})

test('未知请求与错误类型被忽略', () => {
  const waits = new Map([['a:s1:c1', {
    kind: 'question', questionId: 'q1', optionCount: 2, messageIds: ['om_1'], currentMessageId: 'om_1', resolve: () => {},
  }]])
  const handler = createCardActionHandler({ waits, bridge: {}, config, logger: {} })
  handler(event({ action_value: JSON.stringify({ kind: 'dsh-feishu-relay', action: 'approval', requestId: 'missing', decision: 'approve' }) }))
  handler(event())
  assert.equal(waits.has('a:s1:c1'), true)
})

test('多选表单提交按勾选项结算 waiter', () => {
  const resolved = []
  const waits = new Map([['q:s1:r1', {
    kind: 'question', questionId: 'q1', optionCount: 3, multiSelect: true,
    messageIds: ['om_1'], currentMessageId: 'om_1', resolve: (value) => resolved.push(value),
  }]])
  const handler = createCardActionHandler({ waits, bridge: {}, config, logger: {} })
  handler(event({
    action_tag: 'button',
    action_value: '',
    form_value: JSON.stringify({ opt_0: true, opt_1: false, opt_2: true }),
  }))
  assert.equal(waits.has('q:s1:r1'), false)
  assert.deepEqual(resolved, [{ text: '1,3', messageId: undefined, card: { token: 'tok_1', messageId: 'om_1' } }])
})

test('多选表单空提交不结算并提示至少选一项', async () => {
  const replies = []
  const waits = new Map([['q:s1:r1', {
    kind: 'question', questionId: 'q1', optionCount: 2, multiSelect: true,
    messageIds: ['om_1'], currentMessageId: 'om_1', resolve: () => { throw new Error('should not resolve') },
  }]])
  const handler = createCardActionHandler({
    waits, bridge: { reply: async (messageId, text) => { replies.push({ messageId, text }) } }, config, logger: {},
  })
  handler(event({ action_tag: 'button', action_value: '', form_value: JSON.stringify({ opt_0: false, opt_1: false }) }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(waits.has('q:s1:r1'), true)
  assert.equal(replies.length, 1)
  assert.ok(replies[0].text.includes('至少'))
})

test('非多选 waiter 忽略表单提交；表单提交同样校验 owner', () => {
  const waits = new Map([['q:s1:r1', {
    kind: 'question', questionId: 'q1', optionCount: 2, multiSelect: false,
    messageIds: ['om_1'], currentMessageId: 'om_1', resolve: () => { throw new Error('should not resolve') },
  }]])
  const handler = createCardActionHandler({ waits, bridge: {}, config, logger: {} })
  const form = event({ action_tag: 'button', action_value: '', form_value: JSON.stringify({ opt_0: true }) })
  handler(form)
  assert.equal(waits.has('q:s1:r1'), true)
  const ownerWait = new Map([['q:s1:r1', {
    kind: 'question', questionId: 'q1', optionCount: 2, multiSelect: true,
    messageIds: ['om_1'], currentMessageId: 'om_1', resolve: () => { throw new Error('should not resolve') },
  }]])
  const ownerHandler = createCardActionHandler({ waits: ownerWait, bridge: {}, config, logger: {} })
  ownerHandler({ ...form, operator_id: 'ou_other' })
  assert.equal(ownerWait.has('q:s1:r1'), true)
})
