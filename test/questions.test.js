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

test('单选提问通过 sendCard 发送交互卡，按钮回答后更新卡片且不再发文本回执', async () => {
  const sent = []
  const replies = []
  const updated = []
  const bridge = {
    sendCard: async (card) => { sent.push(card); return { data: { message_id: 'om_card' } } },
    send: async (text) => { sent.push(text); return { data: { message_id: 'om_text' } } },
    reply: async (mid, text) => { replies.push({ mid, text }); return {} },
    updateCard: async (token, card) => { updated.push({ token, card }); return {} },
  }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: { interactiveCards: true },
    waitForAnswer: async () => ({ text: '1', messageId: undefined, card: { token: 'tok_1', messageId: 'om_card' } }),
  })
  await responder({
    agent: { session: { id: 's1' } },
    questions: [{ id: 'q', question: '选一个', options: [{ label: '甲' }, { label: '乙' }] }],
  }, async () => {})
  assert.equal(sent.length, 1)
  assert.equal(sent[0].schema, '2.0')
  assert.equal(updated.length, 1)
  assert.equal(updated[0].token, 'tok_1')
  assert.equal(replies.length, 0)
})

test('关闭 interactiveCards 时多选仍发纯文本提问卡', async () => {
  const sent = []
  const bridge = {
    sendCard: async (card) => { sent.push(card); return { data: { message_id: 'om_card' } } },
    send: async (text) => { sent.push(text); return { data: { message_id: 'om_text' } } },
  }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: { interactiveCards: false },
    waitForAnswer: async () => '1',
  })
  await responder({
    agent: { session: { id: 's1' } },
    questions: [{ id: 'q', options: [{ label: '甲' }, { label: '乙' }], multiSelect: true }],
  }, async () => {})
  assert.equal(typeof sent[0], 'string')
})

test('多选提问发送表单卡片，提交后更新卡片', async () => {
  const sent = []
  const updated = []
  const bridge = {
    sendCard: async (card) => { sent.push(card); return { data: { message_id: 'om_card' } } },
    send: async (text) => { sent.push(text); return { data: { message_id: 'om_text' } } },
    reply: async () => ({}),
    updateCard: async (token, card) => { updated.push({ token, card }); return {} },
  }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: { interactiveCards: true },
    waitForAnswer: async () => ({ text: '1,2', messageId: undefined, card: { token: 'tok_2', messageId: 'om_card' } }),
  })
  const out = await responder({
    agent: { session: { id: 's1' } },
    questions: [{ id: 'q', options: [{ label: '甲' }, { label: '乙' }], multiSelect: true }],
  }, async () => {})
  assert.equal(sent.length, 1)
  assert.equal(sent[0].schema, '2.0')
  assert.equal(sent[0].body.elements.some(el => el.tag === 'form'), true)
  assert.equal(updated.length, 1)
  assert.deepEqual(out, { answers: [{ id: 'q', selected: ['甲', '乙'] }] })
})

test('卡片回调不可用时单选提问降级为纯文本卡', async () => {
  const sent = []
  const bridge = {
    cardsUsable: () => false,
    sendCard: async (card) => { sent.push(['card', card]); return { data: { message_id: 'om_card' } } },
    send: async (text) => { sent.push(['text', text]); return { data: { message_id: 'om_text' } } },
    reply: async () => ({}),
  }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: { interactiveCards: true },
    waitForAnswer: async () => '1',
  })
  await responder({
    agent: { session: { id: 's1' } },
    questions: [{ id: 'q', options: [{ label: '甲' }, { label: '乙' }] }],
  }, async () => {})
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'text')
  assert.equal(typeof sent[0][1], 'string')
})
