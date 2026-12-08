import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SUMMARY_SYSTEM_PROMPT,
  buildSummaryPrompt,
  digestTurn,
  parseLlmPoints,
  summarizeTurn,
} from '../src/summarize.js'

const TURN = [
  '我先看了代码，然后在想一个办法。',
  '',
  '## 结论',
  '修掉了 admin 检索测试能读个人库正文的越权问题。',
  '',
  '```js',
  'const secret = 1',
  '```',
  '',
  '| 表 | 说明 |',
  '| --- | --- |',
  '| a | b |',
  '',
  '门禁七项全绿，1227 个测试通过。',
  '',
  '待你处理：是否把 p3-kb 合入 main。',
].join('\n')

test('规则摘要优先取结论段，代码块与表格不产生要点', () => {
  const { points } = digestTurn(TURN, { maxPoints: 3 })
  assert.ok(points.length > 0)
  assert.ok(points.some((point) => point.includes('越权')), points.join(' / '))
  assert.ok(!points.some((point) => point.includes('const secret')), points.join(' / '))
  assert.ok(!points.some((point) => point.includes('| --- |')), points.join(' / '))
})

test('要点数量与单条长度都受上限约束', () => {
  const long = Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 段：${'内容'.repeat(80)}。`).join('\n\n')
  const { points } = digestTurn(long, { maxPoints: 3, pointChars: 40 })
  assert.ok(points.length <= 3, String(points.length))
  for (const point of points) assert.ok(point.length <= 40, point)
})

test('要点保持原文顺序，而不是按打分排序', () => {
  const text = ['## 结论', '先出现的结论。', '', '一段普通描述。', '', '## 总结', '后出现的总结。'].join('\n')
  const { points } = digestTurn(text, { maxPoints: 3 })
  const joined = points.join('\n')
  assert.ok(joined.indexOf('先出现的结论') < joined.indexOf('后出现的总结'), joined)
})

test('待办被单独抽成 todo，不混进要点', () => {
  const { points, todo } = digestTurn(TURN, { maxPoints: 5 })
  assert.ok(todo !== undefined, String(points))
  assert.ok(todo.includes('是否把 p3-kb 合入 main'), todo)
  assert.ok(!points.some((point) => point.startsWith('待你处理')), points.join(' / '))
})

test('空文本或纯噪声返回空结果', () => {
  assert.deepEqual(digestTurn(''), { points: [], todo: undefined })
  assert.deepEqual(digestTurn('```\ncode\n```'), { points: [], todo: undefined })
})

test('LLM 结果解析：合法形状才接受，越界与空项一律拒绝', () => {
  assert.deepEqual(parseLlmPoints({ points: ['a', 'b'], todo: 't' }), { points: ['a', 'b'], todo: 't' })
  assert.equal(parseLlmPoints({ points: [] }), undefined)
  assert.equal(parseLlmPoints({ points: [''] }), undefined)
  assert.equal(parseLlmPoints({ points: 'a' }), undefined)
  assert.equal(parseLlmPoints({ points: Array.from({ length: 9 }, () => 'x') }), undefined)
  assert.equal(parseLlmPoints({ points: ['x'.repeat(201)] }), undefined)
  assert.equal(parseLlmPoints(null), undefined)
})

test('长文本且有 LLM 时走 LLM 摘要', async () => {
  const text = `${TURN}\n\n${'更多细节。'.repeat(400)}`
  const result = await summarizeTurn({
    text,
    minCharsForLlm: 100,
    llm: async () => ({ points: ['LLM 要点一', 'LLM 要点二'], todo: 'LLM 待办' }),
  })
  assert.equal(result.mode, 'llm')
  assert.deepEqual(result.points, ['LLM 要点一', 'LLM 要点二'])
  assert.equal(result.todo, 'LLM 待办')
})

test('LLM 超时回退规则摘要，不抛错', async () => {
  const text = `${TURN}\n\n${'更多细节。'.repeat(400)}`
  const result = await summarizeTurn({
    text,
    minCharsForLlm: 100,
    timeoutMs: 20,
    llm: () => new Promise(() => {}),
  })
  assert.equal(result.mode, 'digest')
  assert.ok(result.points.length > 0, JSON.stringify(result))
})

test('LLM 返回非法形状回退规则摘要', async () => {
  const text = `${TURN}\n\n${'更多细节。'.repeat(400)}`
  const result = await summarizeTurn({ text, minCharsForLlm: 100, llm: async () => ({ points: [] }) })
  assert.equal(result.mode, 'digest')
  assert.ok(result.points.length > 0)
})

test('LLM 抛错与短文本都不调用 LLM', async () => {
  let calls = 0
  const short = await summarizeTurn({ text: '短句。', minCharsForLlm: 100, llm: async () => { calls += 1; return { points: ['x'] } } })
  assert.equal(calls, 0)
  assert.equal(short.mode, 'digest')

  const text = `${TURN}\n\n${'更多细节。'.repeat(400)}`
  const failed = await summarizeTurn({ text, minCharsForLlm: 100, llm: async () => { throw new Error('boom') } })
  assert.equal(failed.mode, 'digest')
  assert.ok(failed.points.length > 0)
})

test('没有文本时 mode 为 none，且不调用 LLM', async () => {
  let calls = 0
  const result = await summarizeTurn({ text: '', llm: async () => { calls += 1; return { points: ['x'] } } })
  assert.equal(result.mode, 'none')
  assert.deepEqual(result.points, [])
  assert.equal(calls, 0)
})

test('标题既不会单独成条，也不会粘在要点开头', () => {
  const text = ['## 结论', '修掉了越权问题。', '', '## 总结', '门禁全绿。', '', '验证'].join('\n')
  const { points } = digestTurn(text)
  for (const point of points) {
    assert.ok(!/^(结论|总结|验证)\b/.test(point), point)
    assert.ok(point.startsWith('修掉') || point.startsWith('门禁'), point)
  }
  assert.ok(points.some(point => point.includes('修掉了越权问题')), points.join(' / '))
})
test('不带句末标点的短碎片与「一、」式小标题不进要点', () => {
  const text = [
    '两件事我都查了，结论如下。',
    '',
    '一、重载状态：还没重载',
    '',
    'relay.lock 的 pid/at 是否变化 + 日志有没有 lark-cli resolved',
    '',
    '查重结论是没有真重复：43 条消息每条恰好一条回复。',
    '',
    '另外 profile 里的 config 一直带着旧值，已同步成新默认。',
  ].join('\n')
  const { points } = digestTurn(text, { maxPoints: 3 })
  assert.ok(points.some((point) => point.includes('没有真重复')), points.join(' / '))
  assert.ok(!points.some((point) => /^一、/.test(point)), points.join(' / '))
  assert.ok(!points.some((point) => point.includes('是否变化')), points.join(' / '))
})
test('LLM 提示词要求结论而不是过程，并按 maxPoints 指定条数', () => {
  const prompt = buildSummaryPrompt('本轮正文', { maxPoints: 3 })
  assert.ok(prompt.includes('本轮正文'), prompt)
  assert.ok(prompt.includes('3'), prompt)
  assert.ok(/结论|交付/.test(prompt), prompt)
  assert.ok(/不要/.test(prompt), prompt)
  assert.ok(/"points"/.test(prompt), prompt)
})

test('LLM 提示词带固定系统约束：JSON、条数、字数、不要 Markdown', () => {
  const system = SUMMARY_SYSTEM_PROMPT
  assert.ok(/JSON/.test(system), system)
  assert.ok(/不要 Markdown|不要Markdown/.test(system), system)
  assert.ok(/points/.test(system), system)
})

test('LLM 多给要点时按 maxPoints 截断，不能突破上限', async () => {
  const result = await summarizeTurn({
    text: '这一轮做了不少事，结论若干。',
    minCharsForLlm: 0,
    maxPoints: 3,
    llm: async () => ({ points: ['一', '二', '三', '四', '五'], todo: undefined }),
  })
  assert.equal(result.mode, 'llm')
  assert.equal(result.points.length, 3, JSON.stringify(result.points))
  assert.deepEqual(result.points, ['一', '二', '三'])
})

test('minCharsForLlm 为 0 时短文本也走 LLM，失败则回退规则', async () => {
  const short = '这一轮把日文档的标题层级修好了。'
  const upgraded = await summarizeTurn({
    text: short,
    minCharsForLlm: 0,
    llm: async () => ({ points: ['层级修好'], todo: undefined }),
  })
  assert.equal(upgraded.mode, 'llm')
  assert.deepEqual(upgraded.points, ['层级修好'])

  const fallback = await summarizeTurn({
    text: short,
    minCharsForLlm: 0,
    llm: async () => { throw new Error('boom') },
  })
  assert.equal(fallback.mode, 'digest')
  assert.ok(fallback.points.length >= 1, JSON.stringify(fallback))
})

test('LLM 结果可以带一句话结论，并原样透传到卡片', async () => {
  const result = await summarizeTurn({
    text: '这一轮把文档时间从 UTC 改成本地时间。',
    minCharsForLlm: 0,
    maxPoints: 3,
    llm: async () => ({
      headline: '文档时间慢了 8 小时，已改成北京时间',
      points: ['3 条历史记录已修正', '凌晨翻篇错位一并修掉'],
      todo: undefined,
    }),
  })
  assert.equal(result.mode, 'llm')
  assert.equal(result.headline, '文档时间慢了 8 小时，已改成北京时间')
  assert.equal(result.points.length, 2)
})

test('结论太长时丢弃结论但保留要点，卡片不能因此变空', async () => {
  const result = await summarizeTurn({
    text: '这一轮做了些事。',
    minCharsForLlm: 0,
    llm: async () => ({ headline: '很'.repeat(200), points: ['要点一'] }),
  })
  assert.equal(result.headline, undefined)
  assert.deepEqual(result.points, ['要点一'])
})

test('没有结论字段时 headline 为 undefined，不编造', () => {
  const parsed = parseLlmPoints({ points: ['一', '二'] })
  assert.equal(parsed.headline, undefined)
  assert.deepEqual(parsed.points, ['一', '二'])
})

test('提示词要求一句话结论，并禁止写施工细节', () => {
  assert.ok(/headline/.test(SUMMARY_SYSTEM_PROMPT), SUMMARY_SYSTEM_PROMPT)
  assert.ok(/一句话|结论/.test(SUMMARY_SYSTEM_PROMPT), SUMMARY_SYSTEM_PROMPT)
  assert.ok(/测试|重载|路径/.test(SUMMARY_SYSTEM_PROMPT), SUMMARY_SYSTEM_PROMPT)
  assert.ok(/headline/.test(buildSummaryPrompt('正文', { maxPoints: 3 })), buildSummaryPrompt('正文', { maxPoints: 3 }))
})
test('被截断的要点直接丢弃，不把半句话发到手机', () => {
  // The model used to satisfy a 30-character limit by ending the sentence with `…`,
  // so the reader received three fragments and no conclusion.
  const parsed = parseLlmPoints({
    headline: '文档自洽但执行顺序会卡住…',
    points: [
      '按任务表执行会缺 amis-runtime 包，需要补一个归属任务',
      '根 AGENTS.md 只保留：文档先行、技术栈、目录边界、安全红线、…',
      'T1 要求五项脚本可跑，但 schema 包到 T4 才建',
      '流程文档要重建...',
    ],
    todo: '是否允许改任务编号；试跑归档是否直接删掉',
  })
  assert.deepEqual(parsed.points, [
    '按任务表执行会缺 amis-runtime 包，需要补一个归属任务',
    'T1 要求五项脚本可跑，但 schema 包到 T4 才建',
  ])
  // An ellipsis on the headline is a cut, not the author's punctuation.
  assert.equal(parsed.headline, '文档自洽但执行顺序会卡住')
})

test('全部要点都被丢弃时仍是可用的结果，卡片退回标题与链接', () => {
  const parsed = parseLlmPoints({ points: ['只写了一半就断…'], todo: undefined })
  assert.deepEqual(parsed.points, [])
})
test('规则摘要宁可退到分句，也不交出半句话', () => {
  // The card is the summary, so a rule-path bullet has to read as a statement. When
  // the first sentence is longer than the budget, the last clause boundary within it
  // is where the bullet ends.
  const long = '根 AGENTS 只保留文档先行与代码一致硬规则，技术栈与目录边界放在架构文档，安全红线单独一节，其余流程内容全部搬到流程文档里。'
  const { points } = digestTurn(`# 会话\n\n${long}\n`, { maxPoints: 1, pointChars: 30 })
  assert.equal(points.length, 1)
  assert.equal(points[0].endsWith('…'), false, `cut mid-sentence: ${points[0]}`)
  assert.match(points[0], /^(?!\s)/u)
  assert.ok(points[0].length <= 30, points[0])
})
