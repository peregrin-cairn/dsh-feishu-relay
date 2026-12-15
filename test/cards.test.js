import test from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptCardAction,
  buildApprovalCard,
  buildQuestionCard,
  buildResolvedCard,
  canUseQuestionCard,
  parseActionValue,
  parseFormSelection,
} from '../src/cards.js'

test('canUseQuestionCard 接受单选/多选且有 1..6 个选项', () => {
  assert.equal(canUseQuestionCard({ options: [{ label: 'A' }] }), true)
  assert.equal(canUseQuestionCard({ options: [{ label: 'A' }], multiSelect: true }), true)
  assert.equal(canUseQuestionCard({ options: [] }), false)
  assert.equal(canUseQuestionCard({ options: Array.from({ length: 7 }, (_, i) => ({ label: `o${i}` })) }), false)
})

test('审批卡包含两个回调按钮，动作值可往返解析', () => {
  const card = buildApprovalCard({
    label: 'T · s1', command: 'bash "npm test"', risk: '会运行测试', argsChars: 800,
    actionBase: { action: 'approval', requestId: 'a:s1:c1' },
  })
  assert.equal(card.schema, '2.0')
  assert.ok(JSON.stringify(card).includes('批准'))
  const buttons = card.body.elements.filter(el => el.tag === 'button')
  assert.equal(buttons.length, 2)
  const values = buttons.map(btn => btn.behaviors[0].value)
  assert.deepEqual(parseActionValue(JSON.stringify(values[0])), {
    kind: 'dsh-feishu-relay', action: 'approval', requestId: 'a:s1:c1', decision: 'approve',
  })
  assert.equal(values[1].decision, 'reject')
  assert.ok(JSON.stringify(card).includes('回复 1 批准 / 2 拒绝'))
})

test('单选提问卡每个选项一个按钮', () => {
  const card = buildQuestionCard({
    label: 'T · s1', header: '选择', question: '怎么处理？', detail: '', context: '背景',
    options: [{ label: '甲' }, { label: '乙' }], docUrl: 'https://x/doc',
    actionBase: { action: 'question', requestId: 'q:s1:r1', questionId: 'q1' },
  })
  const buttons = card.body.elements.filter(el => el.tag === 'button')
  assert.equal(buttons.length, 2)
  const parsed = parseActionValue(JSON.stringify(buttons[1].behaviors[0].value))
  assert.deepEqual(parsed, {
    kind: 'dsh-feishu-relay', action: 'question', requestId: 'q:s1:r1', questionId: 'q1', optionIndex: 1,
  })
})

test('非法动作值返回 undefined；卡片回调只接受 owner', () => {
  assert.equal(parseActionValue('not json'), undefined)
  assert.equal(parseActionValue(JSON.stringify({ kind: 'other' })), undefined)
  const event = {
    type: 'card.action.trigger', operator_id: 'ou_owner', message_id: 'om_1',
    action_value: JSON.stringify({ kind: 'dsh-feishu-relay', action: 'approval', requestId: 'a', decision: 'approve' }),
  }
  assert.equal(acceptCardAction(event, { ownerOpenId: 'ou_owner' }), true)
  assert.equal(acceptCardAction(event, { ownerOpenId: 'ou_other' }), false)
  assert.equal(acceptCardAction(event, {}), false)
  assert.equal(acceptCardAction({ ...event, type: 'im.message.receive_v1' }, { ownerOpenId: 'ou_owner' }), false)
})

test('结果卡去掉按钮并追加结果文字', () => {
  const card = buildApprovalCard({
    label: 'T · s1', command: 'ls', risk: '', argsChars: 800,
    actionBase: { action: 'approval', requestId: 'a:s1:c1' },
  })
  const resolved = buildResolvedCard(card, '已批准')
  assert.equal(resolved.body.elements.some(el => el.tag === 'button'), false)
  assert.equal(resolved.body.elements.some(el => el.element_id === 'relayHint'), false)
  assert.ok(JSON.stringify(resolved).includes('已批准'))
})

test('多选提问卡使用表单勾选框与提交按钮', () => {
  const card = buildQuestionCard({
    label: 'T · s1', question: '选哪些？', context: '背景',
    options: [{ label: '甲' }, { label: '乙' }, { label: '丙' }],
    multiSelect: true,
    actionBase: { action: 'question', requestId: 'q:s1:r1', questionId: 'q1' },
  })
  assert.equal(card.schema, '2.0')
  const form = card.body.elements.find(el => el.tag === 'form')
  assert.ok(form !== undefined)
  const checkers = form.elements.filter(el => el.tag === 'checker')
  assert.equal(checkers.length, 3)
  assert.deepEqual(checkers.map(el => el.name), ['opt_0', 'opt_1', 'opt_2'])
  const submit = form.elements.find(el => el.tag === 'button')
  assert.equal(submit.form_action_type, 'submit')
  assert.equal(submit.behaviors, undefined)
  assert.ok(JSON.stringify(card).includes('提交选择'))
})

test('parseFormSelection 解析勾选结果并忽略未知字段', () => {
  assert.deepEqual(parseFormSelection(JSON.stringify({ opt_0: true, opt_1: false, opt_2: 'true', other: true })), [0, 2])
  assert.deepEqual(parseFormSelection(JSON.stringify({ opt_0: false })), [])
  assert.equal(parseFormSelection('not json'), undefined)
})

test('多选结果卡移除整个表单', () => {
  const card = buildQuestionCard({
    label: 'T · s1', question: '选哪些？',
    options: [{ label: '甲' }, { label: '乙' }],
    multiSelect: true,
    actionBase: { action: 'question', requestId: 'q:s1:r1', questionId: 'q1' },
  })
  const resolved = buildResolvedCard(card, '已答复：甲、乙')
  assert.equal(resolved.body.elements.some(el => el.tag === 'form' || el.tag === 'checker'), false)
  assert.ok(JSON.stringify(resolved).includes('已答复：甲、乙'))
})
