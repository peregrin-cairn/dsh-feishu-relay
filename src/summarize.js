/**
 * Turns one finished turn into a handful of points a phone can read.
 *
 * The rule path is the default because it is instant, free and deterministic;
 * the LLM path is an upgrade that must never make the notification worse — any
 * timeout, shape violation or error falls back to the rule result.
 *
 * Pure apart from the injected `llm` function, which keeps every branch testable
 * without a model.
 */

import { oneLine, stripMarkdown, truncate } from './format.js'

/** Paragraph headings that carry the answer rather than the process. */
const SIGNAL = /结论|总结|完成|已修|已解决|门禁|通过|交付|结果|下一步|待你|需要你|是否|请确认|待确认|注意|风险|决定/

/** Sentence enders used to cut one point out of a paragraph. */
const SENTENCE_END = /[。！？!?；;]|\.\s/

/** `一、` … `十、` headings; they label a section instead of stating a result. */
const ENUM_HEADING = /^[一二三四五六七八九十]+、/

/** A checklist fragment asks something instead of reporting it. */
const CHECKLIST = /是否|有没有|要不要|确认一下/

function firstSentence(text, max) {
  const trimmed = oneLine(text)
  if (trimmed === '') return ''
  const match = trimmed.match(SENTENCE_END)
  const head = match === null ? trimmed : trimmed.slice(0, match.index + 1)
  if (head.length <= max) return head
  // The first sentence does not fit. End the bullet at its last clause boundary so it
  // reads as a statement; a mid-sentence cut with `…` is neither a summary nor a
  // detail, and the document already holds the whole sentence.
  const clause = head.slice(0, max)
  const boundary = Math.max(clause.lastIndexOf('，'), clause.lastIndexOf('、'), clause.lastIndexOf('；'))
  if (boundary >= Math.floor(max / 2)) return `${clause.slice(0, boundary + 1)}`
  return truncate(head, max)
}

function paragraphsOf(text) {
  return stripMarkdown(text)
    .split(/\n{2,}/)
    .map((part) => oneLine(part))
    .filter((part) => part.length >= 6)
    // A bare heading ("结论", "验证") is a label, not a fact worth a bullet.
    .filter((part) => part.length > 10 || SENTENCE_END.test(part))
    // `一、重载状态：还没重载` labels a section; the fact belongs in prose.
    .filter((part) => !ENUM_HEADING.test(part))
    // `relay.lock 的 pid 是否变化 + 日志有没有…` is a next-step checklist, not a
    // result — the phone reader gains nothing from it on a completion card.
    .filter((part) => SENTENCE_END.test(part) || !CHECKLIST.test(part))
}

function scoreOf(paragraph, index, total) {
  let score = 0
  if (SIGNAL.test(paragraph)) score += 3
  if (index === 0) score += 2
  if (index === total - 1) score += 1
  // Long, list-like scraps are usually process chatter, not conclusions.
  if (paragraph.length > 240) score -= 1
  return score
}

/**
 * Deterministic summary of one turn.
 *
 * @param text - the turn body, Markdown or plain.
 * @returns the chosen points in original order, plus a one-line todo if found.
 */
export function digestTurn(text, { maxPoints = 5, pointChars = 60 } = {}) {
  const paragraphs = paragraphsOf(text)
  if (paragraphs.length === 0) return { points: [], todo: undefined }

  let todo
  const candidates = []
  paragraphs.forEach((paragraph, index) => {
    if (todo === undefined && /^(待你|需要你|下一步|请确认|待确认|是否)/.test(paragraph)) {
      todo = truncate(oneLine(paragraph.replace(/^(待你处理|待你决定|需要你|下一步|请确认|待确认)[:：]?\s*/u, '')), 80)
      return
    }
    candidates.push({ paragraph, index, score: scoreOf(paragraph, index, paragraphs.length) })
  })

  const chosen = candidates
    .slice()
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, Math.max(1, maxPoints))
    .sort((a, b) => a.index - b.index)

  const points = chosen
    .map((item) => firstSentence(item.paragraph, pointChars))
    .filter((point) => point !== '')

  return { points, todo }
}

/**
 * Validates an LLM answer. The model is asked for the same shape as the rule
 * path; anything else is treated as a failed upgrade, never as a partial one.
 */
/** A point the model cut short: the sentence stops at an ellipsis it added itself. */
const CUT_SHORT = /(?:…|\.{3,}|。{3,})$/u

/** Removes an ellipsis a model used to end a sentence it could not fit. */
function uncut(text) {
  return text.replace(/(?:…|\.{3,}|。{3,})$/u, '').trimEnd()
}

export function parseLlmPoints(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value.points
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) return undefined
  const points = []
  for (const item of raw) {
    if (typeof item !== 'string') return undefined
    const text = oneLine(item)
    if (text === '' || text.length > 200) return undefined
    // A bullet that ends in an ellipsis is a sentence the model gave up on. Sending
    // it leaves the reader with a fragment, which is neither the summary nor the
    // detail the document holds.
    if (CUT_SHORT.test(text)) continue
    points.push(text)
  }
  const todo = value.todo === undefined || value.todo === null
    ? undefined
    : typeof value.todo === 'string' && oneLine(value.todo).length <= 200
      ? oneLine(value.todo)
      : undefined
  // A missing or oversized headline is dropped on its own: the points still carry
  // the summary, and a 200-character "one-liner" would defeat the purpose.
  const rawHeadline = typeof value.headline === 'string' ? oneLine(value.headline) : ''
  const headline = rawHeadline === '' || rawHeadline.length > 80 ? undefined : uncut(rawHeadline)
  return { ...(headline === undefined ? {} : { headline }), points, todo }
}

/**
 * Fixed instructions for the summary call.
 *
 * The document's 要点 is only worth having if it states outcomes; a model that
 * paraphrases the narration produces the same double-reading the rule path did.
 */
export const SUMMARY_SYSTEM_PROMPT = [
  '你是给手机读者写摘要的编辑。只输出 JSON：{"headline":"…","points":["…"],"todo":"…"}。',
  'headline 是一句话结论，不超过 40 字，写成完整的一句话，回答"这一轮到底改了什么"，让读者只看这一句就够。',
  'points 最多 5 条，每条不超过 60 字，必须是完整的句子，写结果与影响（修好/新增/删除/改成/通过/现在会怎样）。',
  '每条都要写完：写到一半就用省略号结尾的条目会被整条丢弃，读者什么也拿不到；宁可少写一条，也要把话说完。',
  '不要写施工细节：测试数量、重载、文件路径、函数名、"新增 N 个用例"这类内容读者不关心。',
  '不要写过程语（我先、确认一下、接下来、顺便）。不要 Markdown，不要项目符号，句末不加标点。',
  '待你决定的事写进 todo；有多个问题用分号隔开，最多两个；没有就省略该字段。',
].join('')

/** Builds the user message; kept pure so the wording is testable. */
export function buildSummaryPrompt(text, { maxPoints = 3 } = {}) {
  const count = Math.max(1, Math.min(8, Number(maxPoints) || 3))
  return [
    `给下面这一轮工作写一句话结论（headline），再列最多 ${count} 条要点（points）。`,
    '只说读者能感知到的结果：什么坏了、改成了什么、现在会怎样。',
    '如果这轮没有明确结果，返回 {"headline":"","points":[]}，不要用废话凑数。',
    '',
    String(text ?? '').slice(0, 20000),
  ].join('\n')
}

function withTimeout(promise, ms) {
  if (!(Number(ms) > 0)) return promise
  return Promise.race([
    promise,
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), Number(ms))
      if (typeof timer.unref === 'function') timer.unref()
    }),
  ])
}

/**
 * Rule summary, optionally upgraded by an injected LLM.
 *
 * @param text - the turn body.
 * @param llm - optional `(promptText, options) => Promise<unknown>`; when absent
 *   or too slow the rule result stands.
 * @returns `{ points, todo, mode }` where mode is `digest`, `llm` or `none`.
 */
export async function summarizeTurn({
  text,
  llm,
  timeoutMs = 8000,
  minCharsForLlm = 3000,
  maxPoints = 5,
  pointChars = 60,
} = {}) {
  const body = String(text ?? '')
  if (oneLine(body) === '') return { points: [], todo: undefined, mode: 'none' }

  const digest = digestTurn(body, { maxPoints, pointChars })
  if (typeof llm !== 'function' || body.length < Number(minCharsForLlm)) {
    return { ...digest, mode: 'digest' }
  }

  let upgrade
  try {
    upgrade = parseLlmPoints(await withTimeout(Promise.resolve().then(() => llm(body, { maxPoints })), timeoutMs))
  } catch {
    upgrade = undefined
  }
  if (upgrade === undefined) return { ...digest, mode: 'digest' }
  // The prompt asks for at most `maxPoints`; models overshoot, and the point budget
  // is what keeps the card and the document scannable.
  return {
    headline: upgrade.headline,
    points: upgrade.points.slice(0, Math.max(1, Number(maxPoints) || 3)),
    todo: upgrade.todo ?? digest.todo,
    mode: 'llm',
  }
}
