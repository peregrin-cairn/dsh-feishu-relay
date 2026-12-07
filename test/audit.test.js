import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateMessage, backgroundBlock } from '../scripts/audit-messages.mjs'

const DONE_OK = [
  '【完成】按计划执行并探索并行开发 · 5917e369 · 2m0s',
  '一句话：提问消息背景不再混入助手自言自语',
  '· 背景里只留提问理由',
  '· 过滤器的吞段问题也修好了',
  '详情：https://my.feishu.cn/docx/abc#doxcn1',
].join('\n')

const DONE_OLD = [
  '【完成】按计划执行并探索并行开发 · 5917e369',
  '工具 19 次',
  '做了什么：修好时区问题：文档时间改用本地字段生成；3 条历史小节时间已改；新增 3 个时区单测',
  '详情：https://my.feishu.cn/docx/abc',
].join('\n')

test('合规的完成卡没有告警', () => {
  assert.deepEqual(evaluateMessage(DONE_OK), [])
})

test('旧的完成卡同时命中：工具次数、缺一句话、；串行、旧字段', () => {
  const problems = evaluateMessage(DONE_OLD)
  assert.ok(problems.includes('出现工具调用次数'), problems.join(' / '))
  assert.ok(problems.includes('缺一句话结论'), problems.join(' / '))
  assert.ok(problems.includes('要点用 ； 串成一行'), problems.join(' / '))
  assert.ok(problems.includes('仍用「做了什么」旧字段'), problems.join(' / '))
})

test('回执标题缺动作词会被抓出来', () => {
  const problems = evaluateMessage(['【回执】已投递 · 会话 5917e369', '收到：x', '下一步：y'].join('\n'))
  assert.ok(problems.includes('标题缺动作词'), problems.join(' / '))
})

test('Markdown 残留与截断链接都会被抓出来', () => {
  const problems = evaluateMessage(['【完成】k · 12345678', '一句话：**改好了**', '```', '详情：https://x/docx/abc…'].join('\n'))
  assert.ok(problems.includes('残留 Markdown 加粗'), problems.join(' / '))
  assert.ok(problems.includes('残留代码块标记'), problems.join(' / '))
  assert.ok(problems.includes('链接被截断'), problems.join(' / '))
})

test('背景取整个块，跨行的第二段才算数', () => {
  const card = [
    '【提问 · 需你回复】k · 5917e369',
    '问题：用哪种结构？',
    '背景：［助手］问题看清楚了，是卡片太挤。',
    '［助手］我先看一下现在的实现。',
    '［工具输出］4 件事挤成一行',
    '1) 方案一',
    '2) 方案二',
    '回复序号，也可直接回复文字。',
  ].join('\n')
  const block = backgroundBlock(card)
  assert.ok(block.includes('我先看一下现在的实现'), block)
  assert.ok(!block.includes('1) 方案一'), block)
  const problems = evaluateMessage(card)
  assert.ok(problems.includes('背景含过程叙述'), problems.join(' / '))
})

test('背景只在首行有叙述时也能抓到（旧的单行写法）', () => {
  const card = [
    '【提问 · 需你回复】k · 5917e369',
    '问题：选哪个？',
    '背景：［助手］你收到的实际长这样 4 件事挤成一行',
    '1) A',
    '回复序号，也可直接回复文字。',
  ].join('\n')
  assert.ok(evaluateMessage(card).includes('背景含过程叙述'))
})

test('干净的背景不告警', () => {
  const card = [
    '【提问 · 需你回复】k · 5917e369',
    '问题：用哪种结构？',
    '背景：是「做了什么」挤成一行、而且没有一句话结论。',
    '1) 方案一',
    '回复序号，也可直接回复文字。',
  ].join('\n')
  assert.deepEqual(evaluateMessage(card), [])
})

test('旧格式消息只查通用规则，不按新卡片要求判失败', () => {
  const old = ['【任务结束】按计划执行并探索并行开发 · 5917e369 · 57s', '工具 9 次', '• 两件事我都查了，结论如下。'].join('\n')
  const problems = evaluateMessage(old)
  // 旧格式没有一句话/分行要求，只应命中真正的残留
  assert.ok(!problems.includes('缺一句话结论'), problems.join(' / '))
})
