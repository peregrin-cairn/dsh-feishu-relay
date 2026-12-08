/**
 * The card is the summary; the document is the detail.
 *
 * These pin the rule that makes that split work: a bullet that stops mid-sentence is
 * neither a summary nor a detail. The truncation seen in practice ended bullets with
 * `…` after thirty characters — "根 AGENTS.md 只保留：…、安全红线、…" — because the
 * prompt asked for a length the model could only meet by cutting the sentence.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  HEADLINE_MAX, POINT_MAX, POINTS_IN_CARD, renderTurnEnd,
} from '../src/format.js'
import { tailClamp } from '../src/format.js'
import { SUMMARY_SYSTEM_PROMPT, buildSummaryPrompt } from '../src/summarize.js'

test('a bullet gets the room a sentence needs', () => {
  assert.equal(POINT_MAX, 60)
  assert.equal(HEADLINE_MAX, 40)
})

test('the card keeps up to five bullets', () => {
  assert.equal(POINTS_IN_CARD, 5)
  const points = ['一', '二', '三', '四', '五', '六']
  const card = renderTurnEnd({ label: '会话 12345678', points })
  for (const point of ['一', '二', '三', '四', '五']) assert.match(card, new RegExp(`· ${point}`))
  assert.match(card, /另有 1 项见详情/)
})

test('several decisions are numbered so a one-key reply answers them', () => {
  // "确认两点：A；B" left the reader no way to answer from the phone.
  const card = renderTurnEnd({
    label: '会话 12345678',
    todo: '试跑归档是否直接删掉；流程文档清空成占位还是直接删除',
  })
  assert.match(card, /要你决定：/)
  assert.match(card, /1\) 试跑归档是否直接删掉/)
  assert.match(card, /2\) 流程文档清空成占位还是直接删除/)
})

test('a single decision stays on the label line, unnumbered', () => {
  const card = renderTurnEnd({ label: '会话 12345678', todo: '是否允许改任务编号' })
  assert.match(card, /^要你决定：是否允许改任务编号$/m)
  assert.doesNotMatch(card, /1\)/)
})

test('three or more decisions keep the first two', () => {
  const card = renderTurnEnd({ label: '会话 12345678', todo: '甲；乙；丙' })
  assert.match(card, /1\) 甲/)
  assert.match(card, /2\) 乙/)
  assert.doesNotMatch(card, /丙/)
})

test('the prompt asks for complete sentences within the new budget', () => {
  assert.match(SUMMARY_SYSTEM_PROMPT, /60/)
  assert.match(SUMMARY_SYSTEM_PROMPT, /完整|整句/)
  assert.match(SUMMARY_SYSTEM_PROMPT, /省略号|…/)
})

test('the prompt asks for up to five bullets', () => {
  assert.match(buildSummaryPrompt('正文', { maxPoints: 5 }), /5/)
  assert.equal(readFileSync(new URL('../src/format.js', import.meta.url), 'utf8').includes('POINTS_IN_CARD = 5'), true)
})

test('a long background keeps whole sentences from the end', () => {
  // The card used to cut by characters, landing mid-word: "…heck），T1 起才铺功能".
  const text = [
    '先看了仓库。',
    '门禁脚本从第一天就要真，链接与计数都要能对上。',
    '端点与页面登记可以留到收尾阶段。',
  ].join('')
  const kept = tailClamp(text, 30)
  assert.equal(kept, '端点与页面登记可以留到收尾阶段。')
  assert.doesNotMatch(kept, /^[），。、]/u, 'does not start on a stray separator')
})

test('a single over-long sentence is cut at a word boundary, not mid-token', () => {
  const kept = tailClamp('the gate script must pass docs:check from day one', 24)
  assert.equal(kept.startsWith('heck'), false)
  assert.match(kept, /^[A-Za-z]/)
})

test('background carries no dangling code marker', () => {
  const kept = tailClamp('前面一句。另外 `docs:check` 从第一天就要真。', 20)
  assert.equal(kept.includes('`'), false, `kept a code marker: ${kept}`)
})

test('a background within the cap is returned untouched', () => {
  assert.equal(tailClamp('一句话。', 200), '一句话。')
  assert.equal(tailClamp('', 200), '')
  assert.equal(tailClamp('任意', 0), '')
})
