import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateDocument, splitSections, parseClock, stampDate } from '../scripts/audit-doc.mjs'

const NOW = new Date(2026, 11, 6, 17, 30, 0) // local, matches the fixtures below

const GOOD = [
  '# DSH 值守 · 会话A · 2026-12-06',
  '',
  '## 17:20:05',
  '',
  '耗时 2m0s ｜ 工具 3 次',
  '',
  '**要点**',
  '',
  '1. 结论一',
  '2. 结论二',
  '',
  '**细节**',
  '',
  '### 小节一',
  '',
  '正文内容。',
  '',
  '## 16:10:00',
  '',
  '**要点**',
  '',
  '1. 更早的结论',
  '',
  '**细节**',
  '',
  '另一段正文。',
].join('\n')

test('结构正常的文档没有告警', () => {
  assert.deepEqual(evaluateDocument(GOOD, { now: NOW }), [])
})

test('小节按时间戳切分，代码块里的标题不算小节', () => {
  const doc = [
    '## 10:00:00',
    '',
    '```',
    '## 09:00:00',
    '```',
    '',
    '## 09:30:00',
  ].join('\n')
  const sections = splitSections(doc)
  assert.deepEqual(sections.map((s) => s.clock), ['10:00:00', '09:30:00'])
})

test('时间戳解析支持带秒与不带秒', () => {
  assert.equal(parseClock('17:20:05'), 17 * 3600 + 20 * 60 + 5)
  assert.equal(parseClock('17:20'), 17 * 3600 + 20 * 60)
  assert.equal(parseClock('乱写'), undefined)
})

test('残留「第 N 轮」与小节标题非时间戳都会报警', () => {
  const doc = ['## 第 1 轮 · 06:42', '', '正文。'].join('\n')
  const problems = evaluateDocument(doc, { now: NOW })
  assert.ok(problems.includes('小节标题不是时间戳'), problems.join(' / '))
  assert.ok(problems.includes('残留「第 N 轮」'), problems.join(' / '))
})

test('顺序不是倒序时报警', () => {
  const doc = ['## 09:00:00', '', '甲。', '', '## 10:00:00', '', '乙。'].join('\n')
  assert.ok(evaluateDocument(doc, { now: NOW }).includes('小节不是倒序（最新应在最上面）'))
})

test('UTC 时间会被识破：与本地时间差约 8 小时', () => {
  // 文档写的是 UTC 09:30，本地此刻 17:30
  const doc = ['## 09:30:00', '', '正文。'].join('\n')
  assert.ok(evaluateDocument(doc, { now: NOW }).includes('最新小节时间与本地时间差约 8 小时，可能写的是 UTC'))
})

test('围栏不成对要报警', () => {
  const doc = ['## 17:00:00', '', '```', '未闭合'].join('\n')
  assert.ok(evaluateDocument(doc, { now: NOW }).includes('代码块围栏不成对'))
})

test('要点超过 3 条要报警', () => {
  const doc = [
    '## 17:00:00',
    '',
    '**要点**',
    '',
    '1. 一',
    '2. 二',
    '3. 三',
    '4. 四',
  ].join('\n')
  assert.ok(evaluateDocument(doc, { now: NOW }).includes('要点超过 3 条'))
})

test('相邻小节的重复长段落要报警', () => {
  const duplicated = '这是一段足够长的正文，用来验证相邻小节之间出现完全相同的段落时会被当成重复内容抓出来。'
  const doc = ['## 17:00:00', '', duplicated, '', '## 16:00:00', '', duplicated].join('\n')
  assert.ok(evaluateDocument(doc, { now: NOW }).includes('小节之间有完全重复的段落'))
})

test('标题过深要报警', () => {
  const doc = ['## 17:00:00', '', '##### 太深了', '', '正文。'].join('\n')
  assert.ok(evaluateDocument(doc, { now: NOW }).includes('标题层级过深（##### 及以上）'))
})

test('空小节要报警', () => {
  const doc = ['## 17:00:00', '', '## 16:00:00', '', '正文。'].join('\n')
  assert.ok(evaluateDocument(doc, { now: NOW }).includes('存在只有标题没有内容的小节'))
})
test('正文或表格里提到「第 N 轮」不算违规，只有标题里出现才算', () => {
  const prose = ['## 17:00:00', '', '旧版标题是 `## 第 1 轮 · 06:42`，现在改成时间戳。'].join('\n')
  assert.ok(!evaluateDocument(prose, { now: NOW }).includes('残留「第 N 轮」'))

  const table = ['## 17:00:00', '', '| 规则 | 说明 |', '|-|-|', '| 没有第 1 轮字样 | 检查误伤自己 |'].join('\n')
  assert.ok(!evaluateDocument(table, { now: NOW }).includes('残留「第 N 轮」'))

  const heading = ['## 第 1 轮 · 06:42', '', '正文。'].join('\n')
  assert.ok(evaluateDocument(heading, { now: NOW }).includes('残留「第 N 轮」'))
})

test('代码块里引用的「要点」不会让点数重新计数', () => {
  const doc = [
    '## 17:00:00',
    '',
    '**要点**',
    '',
    '1. 一',
    '2. 二',
    '',
    '**细节**',
    '',
    '```',
    '**要点**',
    '1. 引用的示例一',
    '2. 引用的示例二',
    '3. 引用的示例三',
    '```',
  ].join('\n')
  assert.ok(!evaluateDocument(doc, { now: NOW }).includes('要点超过 3 条'))
})
test('dated section headings are recognised, and old bare clocks still parse', () => {
  // A session-scoped document keeps weeks of turns, so its headings carry the date.
  assert.equal(parseClock('2026-12-08 15:30:42'), 15 * 3600 + 30 * 60 + 42)
  assert.equal(parseClock('15:30:42'), 15 * 3600 + 30 * 60 + 42)
  assert.deepEqual(stampDate('2026-12-08 15:30:42'), '2026-12-08')
  assert.equal(stampDate('15:30:42'), undefined)
})

test('sections are ordered by date first, so a long document does not look inverted', () => {
  const doc = [
    '## 2026-12-08 09:00:00', '', '今天这一轮。', '',
    '## 2026-12-07 23:00:00', '', '昨天那一轮。', '',
  ].join('\n')
  assert.deepEqual(evaluateDocument(doc, { now: new Date(2026, 11, 8, 9, 30, 0) }), [])
})

test('a genuinely inverted long document is still reported', () => {
  const doc = [
    '## 2026-12-07 23:00:00', '', '昨天那一轮。', '',
    '## 2026-12-08 09:00:00', '', '今天这一轮。', '',
  ].join('\n')
  assert.match(evaluateDocument(doc, { now: new Date(2026, 11, 8, 9, 30, 0) }).join(' '), /倒序/)
})

test('the UTC check applies only to today, because an idle session is not a bug', () => {
  // A document whose newest turn was yesterday would otherwise report an 8-hour drift.
  const old = ['## 2026-12-01 09:00:00', '', '很久以前。', ''].join('\n')
  assert.doesNotMatch(evaluateDocument(old, { now: new Date(2026, 11, 8, 9, 30, 0) }).join(' '), /UTC/)
})
test('a section tagged 提问 is a valid section heading', () => {
  // Questions get their own section now, so their cards can link to the reasoning.
  const doc = ['## 2026-12-08 09:00:00 提问', '', '问题：继续吗？', ''].join('\n')
  assert.doesNotMatch(evaluateDocument(doc, { now: new Date(2026, 11, 8, 9, 30, 0) }).join(' '), /不是时间戳/)
})
