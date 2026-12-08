/**
 * Question detail belongs in the document, not squeezed into a card.
 *
 * A question card is capped at eight lines and about 200 background characters, so a
 * question whose reasoning is longer arrives as a fragment the reader cannot judge.
 * The card asks; the document carries the argument; the card links to it.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { questionSection } from '../src/docs.js'
import { OPTION_MAX, QUESTION_BRIEF_MAX, renderQuestion } from '../src/format.js'
import { clockOfSection } from '../src/docs.js'

const QUESTION = {
  header: 'Q1 流程文档位置',
  question: '新流程的规则与状态放在哪里？',
  detail: '这决定了后续所有门禁写在哪。',
  options: [
    { label: 'docs/process/', description: '规则与状态集中在这里' },
    { label: 'docs/review/', description: '沿用上一轮目录名' },
    { label: '根 AGENTS.md 单文件', description: '不新增目录' },
  ],
}
const CONTEXT = '门禁脚本从第一天就要真，链接、计数、命令存在都要能对上。端点与表可以在收尾阶段登记。'

test('the document section keeps the whole background and every option', () => {
  const section = questionSection({ at: '2026-12-08 10:24:45', question: QUESTION, context: CONTEXT })
  assert.match(section, /^## 2026-12-08 10:24:45 提问$/m)
  assert.match(section, /Q1 流程文档位置/)
  assert.match(section, /新流程的规则与状态放在哪里？/)
  assert.match(section, /这决定了后续所有门禁写在哪。/)
  // The 200-character squeeze must not apply here.
  assert.match(section, /端点与表可以在收尾阶段登记。/)
  for (const option of QUESTION.options) assert.match(section, new RegExp(option.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

test('the section is still readable as a section clock', () => {
  const section = questionSection({ at: '2026-12-08 10:24:45', question: QUESTION, context: CONTEXT })
  assert.equal(clockOfSection(section), '2026-12-08 10:24:45')
})

test('a question without context or options still renders a usable section', () => {
  const section = questionSection({ at: '2026-12-08 10:24:45', question: { question: '继续吗？' } })
  assert.match(section, /继续吗？/)
  assert.doesNotMatch(section, /选项/)
})

test('the card keeps a brief background and links to the document', () => {
  const card = renderQuestion({
    label: 'k · 12345678',
    question: QUESTION.question,
    header: QUESTION.header,
    context: CONTEXT,
    options: QUESTION.options,
    docUrl: 'https://my.feishu.cn/docx/abc#block',
  })
  const background = card.split('\n').find((line) => line.startsWith('背景：'))
  assert.ok(background !== undefined, card)
  assert.ok(background.length <= QUESTION_BRIEF_MAX + 3, background)
  assert.match(card, /详情：https:\/\/my\.feishu\.cn\/docx\/abc#block/)
  assert.ok(card.split('\n').length <= 8, card)
})

test('without a document the card falls back to the longer background', () => {
  // Long enough that the two budgets differ; otherwise the test cannot tell them apart.
  const long = `${CONTEXT}${'门禁脚本还要检查脚本目标文件存在、状态单源、证据文件存在。'.repeat(6)}`
  const card = renderQuestion({
    label: 'k · 12345678',
    question: QUESTION.question,
    context: long,
    options: QUESTION.options,
  })
  assert.doesNotMatch(card, /详情：/)
  const background = card.split('\n').find((line) => line.startsWith('背景：'))
  assert.ok(background.length > QUESTION_BRIEF_MAX + 3, background)
})

test('the document link is never truncated, however long it is', () => {
  const long = `https://my.feishu.cn/docx/${'x'.repeat(120)}#block`
  const card = renderQuestion({ label: 'k', question: '问？', docUrl: long })
  assert.match(card, new RegExp(`详情：${long}$`, 'm'))
})

test('an option line is short enough to read on a phone', () => {
  // Full descriptions live in the document; the card only needs enough to choose by.
  const card = renderQuestion({
    label: 'k',
    question: '选哪个？',
    options: [{ label: 'docs/process/', description: '规则与状态集中在这里，根 AGENTS 只留编码红线并指向它，与内容文档物理分开' }],
    docUrl: 'https://my.feishu.cn/docx/abc',
  })
  const option = card.split('\n').find((line) => line.startsWith('1) '))
  assert.ok(option !== undefined, card)
  assert.ok(option.length <= OPTION_MAX + 1, option)
})
