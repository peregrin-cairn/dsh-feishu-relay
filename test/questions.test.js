import test from 'node:test'
import assert from 'node:assert/strict'
import { createQuestionResponder, renderQuestion } from '../src/questions.js'

const store = () => ({
  putRequest: async () => {}, setRequestState: async () => {},
  beginMessage: async () => true, finishMessage: async () => {},
})

test('未值守会话交给网页', async () => {
  const next = async () => ({ answers: [{ id: 'q', selected: ['web'] }] })
  const responder = createQuestionResponder({ shouldHandle: () => false, bridge: {}, state: store(), config: {}, waitForAnswer: async () => '1' })
  const out = await responder({ questions: [{ id: 'q', options: [{ label: 'a' }] }] }, next)
  assert.deepEqual(out, { answers: [{ id: 'q', selected: ['web'] }] })
})

test('renderQuestion 在没有背景时保持原样', () => {
  const text = renderQuestion({ id: 'q', question: '选哪个？', options: [{ label: 'A' }] }, '会话 x')
  assert.ok(text.startsWith('【提问 · 需你回复】会话 x'), text)
  assert.ok(!text.includes('背景'))
})

test('renderQuestion 把上一条回复作为背景夹在问题与选项之间', () => {
  const text = renderQuestion(
    { id: 'q', question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }] },
    '会话 x',
    '这里是需要你先看的需求摘要',
  )
  const contextAt = text.indexOf('这里是需要你先看的需求摘要')
  const optionsAt = text.indexOf('1) A')
  assert.ok(contextAt > 0 && optionsAt > contextAt)
  assert.ok(text.includes('背景：'), text)
})

test('无客户端时走飞书并跨多题串行', async () => {
  const sent = []
  const bridge = {
    send: async (text) => { sent.push(text); return { data: { message_id: `om_${sent.length}` } } },
    reply: async () => ({}),
  }
  const answers = ['1', '自定义']
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: {},
    waitForAnswer: async () => answers.shift(),
  })
  const out = await responder({ agent: { session: { id: 's1' } }, questions: [
    { id: 'q1', question: '选一个', options: [{ label: '甲' }] },
    { id: 'q2', question: '补充' },
  ] }, async () => { throw new Error('should not delegate') })
  assert.equal(sent.length, 2)
  assert.deepEqual(out, { answers: [{ id: 'q1', selected: ['甲'] }, { id: 'q2', selected: [], custom: '自定义' }] })
})

test('值守会话即使网页在线也走飞书', async () => {
  const sent = []
  const bridge = { send: async (text) => { sent.push(text); return { data: { message_id: 'om_1' } } }, reply: async () => ({}) }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: {},
    waitForAnswer: async () => '1',
  })
  const out = await responder({ agent: { session: { id: 's1' } }, questions: [{ id: 'q', options: [{ label: '甲' }] }] }, async () => { throw new Error('should not delegate') })
  assert.deepEqual(out, { answers: [{ id: 'q', selected: ['甲'] }] })
  assert.equal(sent.length, 1)
})

test('timed 请求交给客户端处理', async () => {
  const responder = createQuestionResponder({ shouldHandle: () => true, bridge: {}, state: store(), config: {}, waitForAnswer: async () => '1' })
  const out = await responder({ questions: [{ id: 'q' }], wait: { callId: 'c', timed: true } }, async () => ({ answers: [] }))
  assert.deepEqual(out, { answers: [] })
})

test('renders session label in the message header', async () => {
  const sent = []
  const bridge = {
    send: async (text) => { sent.push(text); return { data: { message_id: 'om_1' } } },
    reply: async () => ({}),
  }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: {},
    waitForAnswer: async () => '1',
    describeSession: async () => 'TASK-ALPHA',
  })
  await responder({ agent: { session: { id: 's1' } }, questions: [{ id: 'q', options: [{ label: 'A' }] }] }, async () => {})
  assert.ok(sent[0].includes('TASK-ALPHA'))
})

test('收到飞书答案后回执确认，并引用用户那条消息', async () => {
  const replies = []
  const bridge = {
    send: async () => ({ data: { message_id: 'om_card' } }),
    reply: async (messageId, text) => { replies.push({ messageId, text }); return {} },
  }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: {},
    waitForAnswer: async () => ({ text: '1', messageId: 'om_user' }),
  })
  await responder(
    { agent: { session: { id: 's1' } }, questions: [{ id: 'q', question: '选一个', options: [{ label: '甲' }] }] },
    async () => {},
  )
  assert.equal(replies.length, 1)
  assert.equal(replies[0].messageId, 'om_user')
  assert.ok(replies[0].text.includes('甲'))
})

test('纯文本答案（无消息编号）也能回执，回执挂在题卡上', async () => {
  const replies = []
  const bridge = {
    send: async () => ({ data: { message_id: 'om_card' } }),
    reply: async (messageId, text) => { replies.push({ messageId, text }); return {} },
  }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: {},
    waitForAnswer: async () => '自由回答',
  })
  await responder(
    { agent: { session: { id: 's1' } }, questions: [{ id: 'q', question: '补充' }] },
    async () => {},
  )
  assert.equal(replies.length, 1)
  assert.equal(replies[0].messageId, 'om_card')
  assert.ok(replies[0].text.includes('自由回答'))
})

test('native gone 时继续等飞书而不是立即失败', async () => {
  const responder = createQuestionResponder({
    shouldHandle: () => true,
    bridge: { send: async () => ({ data: { message_id: 'om_1' } }), reply: async () => ({}) },
    state: store(),
    config: {},
    waitForAnswer: async () => '1',
    beginNative: () => Promise.resolve({ kind: 'gone' }),
    firstOfNative: async () => ({ kind: 'gone' }),
  })
  const out = await responder({ agent: { session: { id: 's1' } }, questions: [{ id: 'q', options: [{ label: '甲' }] }] }, async () => 'x')
  assert.deepEqual(out, { answers: [{ id: 'q', selected: ['甲'] }] })
})

test('提问在等待前已取消时立即结束，不进入永久等待', async () => {
  const controller = new AbortController()
  controller.abort()
  let waitCalls = 0
  const responder = createQuestionResponder({
    shouldHandle: () => true,
    bridge: { send: async () => ({ data: { message_id: 'om_1' } }), reply: async () => ({}) },
    state: store(),
    config: {},
    waitForAnswer: () => { waitCalls += 1; return new Promise(() => {}) },
  })
  const result = await Promise.race([
    responder({
      agent: { session: { id: 's1' } },
      questions: [{ id: 'q', options: [{ label: '甲' }] }],
      signal: controller.signal,
    }, async () => 'x').then(() => ({ kind: 'resolved' }), (error) => ({ kind: 'rejected', error })),
    new Promise((resolve) => setTimeout(() => resolve({ kind: 'timeout' }), 100)),
  ])
  assert.equal(result.kind, 'rejected', result)
  assert.equal(waitCalls, 0)
})
