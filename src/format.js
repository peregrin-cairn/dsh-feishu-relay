/**
 * One vocabulary and one shape for everything the relay sends to Feishu.
 *
 * The chat log showed why this module exists: five prefixes, twelve receipt
 * phrasings and 73% of all characters spent on raw Markdown dumps that Feishu
 * renders as plain text. Every message now starts with a fixed prefix, carries
 * the same field labels (时间 / 做了什么 / 收到 / 原因 / 下一步 / 详情), and nothing
 * raw survives `stripMarkdown`.
 *
 * Two rules matter most for a phone reader:
 * - a link is a field value, never truncated — a cut URL cannot be opened;
 * - a decision is announced in the header, before the prose.
 *
 * Pure: no fs, no network, no DSH imports.
 */

/** The only prefixes a message may start with. */
export const PREFIX = Object.freeze({
  watch: '【值守】',
  question: '【提问】',
  approval: '【审批】',
  done: '【完成】',
  failed: '【失败】',
  receipt: '【回执】',
  overview: '【总览】',
  progress: '【进度】',
})

/** The only words a receipt may use for what happened. */
export const RECEIPT_ACTIONS = Object.freeze(['已答复', '已投递', '需重答', '未生效', '已处理', '已失效', '失败'])

/** How much of the person's own text a receipt may echo before `…`. */
export const RECEIPT_ECHO_MAX = 32

/** Background a question card may carry; the option list must stay visible. */
export const QUESTION_CONTEXT_MAX = 200

/**
 * Background a question card carries when the document holds the full excerpt.
 *
 * Two sentences are enough to judge most questions on a phone; the rest is one tap
 * away, and spending the card's eight lines on prose hides the options.
 */
export const QUESTION_BRIEF_MAX = 120

/**
 * Longest one option line may be, including its description.
 *
 * A phone shows about twenty CJK characters per line, so a sixty-character option wraps
 * three times and pushes the rest of the card off the screen. The documents holds the
 * full description.
 */
export const OPTION_MAX = 40

/**
 * Longest a single point may be in a turn-end summary.
 *
 * This is the room a whole sentence needs. A shorter budget made the summarizer cut
 * sentences short with `…`, which leaves the reader with neither a summary nor a
 * detail — the document holds the detail, so the card has to finish its thought.
 */
export const POINT_MAX = 60

/** Longest the one-line conclusion may be. */
export const HEADLINE_MAX = 40

/** How many points the "做了什么" field holds before it defers to the document. */
export const POINTS_IN_CARD = 5

const SESSION_TITLE_MAX = 40
const DEFAULT_ACTION = '已处理'

/** A line that is only a section label carries no meaning on a phone card. */
const LABEL_ONLY = /^(结论|总结|摘要|结果|验证|背景|下一步|注意|风险|变更|影响|备注)$/

/** Turns any multi-line fragment into one line so it cannot break the layout. */
export function oneLine(input) {
  return String(input ?? '').replace(/\s+/g, ' ').trim()
}

/** Shortens `text` to `max` characters, ending in `…` when it had to cut. */
export function truncate(text, max) {
  const value = String(text ?? '')
  if (max <= 0) return ''
  if (value.length <= max) return value
  const keep = Math.max(1, max - 1)
  let cut = keep
  // Never leave half an identifier behind: "event channe…" reads like corruption.
  // CJK has no spaces, so a hard cut stays correct there.
  if (/[A-Za-z0-9]/.test(value[keep] ?? '') && /[A-Za-z0-9_]/.test(value[keep - 1] ?? '')) {
    let index = keep - 1
    while (index > 0 && /[A-Za-z0-9_.-]/.test(value[index])) index -= 1
    if (index > 0) cut = index + 1
  }
  return `${value.slice(0, cut).trimEnd()}…`
}

/**
 * Removes Markdown that Feishu would show as literal punctuation: fenced code,
 * tables, emphasis, links, inline code, attachment placeholders. Code content is
 * dropped rather than flattened — a phone reader cannot use it anyway, and the
 * full body lives in the linked document.
 */
export function stripMarkdown(input, { keepCode = false } = {}) {
  const out = []
  let inFence = false
  for (const raw of String(input ?? '').split('\n')) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      // An error message or command often *is* a fenced block; dropping its body
      // would leave the card with nothing to act on.
      if (!keepCode) continue
      out.push(raw.trimEnd())
      continue
    }
    if (/^\s*\|/.test(raw)) continue
    if (/^\s*<file\b/.test(raw)) continue
    const heading = /^\s{0,3}#{1,6}\s+/.test(raw)
    const text = raw
      .replace(/<file\b[^>]*>/g, '')
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*[-*+]\s+/, '')
      .replace(/^\s*\d+[.)]\s+/, '')
      .replace(/^\s*>\s?/, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .trimEnd()
    out.push(text)
    // A heading owns its own paragraph: without this the word "结论" is glued to
    // the first sentence below it and every summary point starts with it.
    if (heading) out.push('')
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** Number of lines a rendered message occupies. */
export function lineCount(text) {
  return String(text ?? '').split('\n').length
}

/**
 * My own narration about the process: "先看一下", "让我确认", "你收到的实际长这样".
 *
 * A question card is built from the assistant turn, so without this the background
 * opens with whatever I was muttering while investigating, and the reader has to
 * dig for the one sentence that explains the question.
 */
const NARRATION = /^(我|我们|咱们)(先|来|会|要|需要|打算|再看|看一下|看下|确认)|^让我|^先看|^下面|^接下来|^好的[，,]?|^收到[，,]|^明白[，,]?|^你(收到|看|可能)|^这轮我|^顺便/

/** Labels the relay itself writes in front of a background segment. */
const SEGMENT_LABEL = /^［[^］]*］\s*/

/**
 * The last `cap` characters of `text`, starting at a sentence boundary.
 *
 * The reason for a question is written just before it, so the tail is what matters;
 * cutting by characters started mid-word (`…heck），T1 起才铺功能`) and left a code
 * span's closing backtick behind. Whole sentences from the end, and no backticks at
 * all, because the card is plain text.
 *
 * @param text - the background prose.
 * @param cap - the most characters to keep.
 * @returns the tail, or '' when nothing fits.
 */
export function tailClamp(text, cap) {
  const value = String(text ?? '').replace(/`+/gu, '').trim()
  if (cap <= 0 || value === '') return ''
  if (value.length <= cap) return value
  const sentences = value.split(/(?<=[。！？；!?;\n])/u).map((part) => part.trim()).filter((part) => part !== '')
  const kept = []
  let size = 0
  for (let index = sentences.length - 1; index >= 0; index -= 1) {
    const sentence = sentences[index]
    if (size + sentence.length > cap) {
      // Nothing collected yet means one sentence is longer than the whole budget.
      if (kept.length === 0) return clampTailToken(sentence, cap)
      break
    }
    kept.unshift(sentence)
    size += sentence.length
  }
  return kept.join('')
}

/** The tail of one long run of text, moved forward to the next word boundary. */
function clampTailToken(text, cap) {
  let start = Math.max(0, text.length - cap)
  // Step over the remains of a word or identifier the cut landed inside.
  while (start < text.length - 1 && /[A-Za-z0-9_.-]/u.test(text[start]) && /[A-Za-z0-9_.-]/u.test(text[start - 1] ?? '')) {
    start += 1
  }
  // A leading separator reads like a typo on a card.
  while (start < text.length - 1 && /[，。、；：)）】」』,.!?;:\s]/u.test(text[start])) start += 1
  return text.slice(start).trim()
}

/**
 * Removes narration and restatements of the question from a background block.
 *
 * Kept intentionally blunt: a sentence is dropped only when it clearly talks about
 * the work rather than the subject, because wrongly deleting the one sentence that
 * explains the question is worse than showing a little noise.
 */
export function dropNarration(text, { question } = {}) {
  const asked = oneLine(stripMarkdown(question)).replace(/[。！？?]+$/u, '')
  const kept = []
  // Split on segment labels first: a narration sentence without a terminal period
  // must not swallow the tool output that follows it.
  for (const chunk of String(text ?? '').split(/(?=［[^］]*］)/u)) {
    for (const raw of chunk.split(/(?<=[。！？])/u)) {
      const labelled = raw.trim()
      if (labelled === '') continue
      const labelMatch = labelled.match(SEGMENT_LABEL)
      const label = labelMatch === null ? '' : labelMatch[0]
      const sentence = labelled.replace(SEGMENT_LABEL, '').trim()
      if (sentence === '') continue
      if (NARRATION.test(sentence)) continue
      // The card already shows the question one line above.
      if (asked !== '' && oneLine(sentence).replace(/[。！？?]+$/u, '') === asked) continue
      // Keep the segment label (it says whose words these are) but drop the lead-in.
      kept.push(`${label}${sentence.replace(/^(问题看清楚了|结论是|确认了)[，,]\s*/u, '')}`)
    }
  }
  return kept.join(' ').replace(/\s+/g, ' ').trim()
}

/** Markdown body → one plain line, label-only lines and narration dropped, then truncated. */
export function condense(text, max, options = {}) {
  const kept = stripMarkdown(text)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !LABEL_ONLY.test(line))
  return truncate(dropNarration(kept.join(' '), options), max)
}

/**
 * `标题 · 后8位`, the only session identity any message shows.
 *
 * A bare eight-character suffix was unreadable with several sessions running,
 * and a stray long title could wrap the whole card, so the title is capped.
 */
export function sessionLabel({ title, sessionId } = {}) {
  const id = String(sessionId ?? '')
  const suffix = id.slice(-8)
  const name = truncate(oneLine(title), SESSION_TITLE_MAX)
  if (name === '') return suffix === '' ? '会话' : `会话 ${suffix}`
  return suffix === '' ? name : `${name} · ${suffix}`
}

/** `【回执 · 已答复】label` plus `收到/原因` and `下一步`, never over four lines. */
export function renderReceipt({ action, label, echo, reason, next } = {}) {
  const act = RECEIPT_ACTIONS.includes(action) ? action : DEFAULT_ACTION
  const lines = [`${PREFIX.receipt.replace('】', ` · ${act}】`)}${oneLine(label)}`]
  const reasonText = oneLine(reason)
  if (reasonText !== '') lines.push(`原因：${truncate(reasonText, RECEIPT_ECHO_MAX * 2)}`)
  else lines.push(`收到：${truncate(oneLine(echo), RECEIPT_ECHO_MAX)}`)
  if (oneLine(next) !== '') lines.push(`下一步：${truncate(oneLine(next), 80)}`)
  return lines.join('\n')
}

/** `【提问 · 需你回复】`: question, capped background, options, one reply hint. */
export function renderQuestion({ label, header, question, detail, context, options = [], multiSelect = false, docUrl } = {}) {
  const link = oneLine(docUrl)
  const lines = [`${PREFIX.question.replace('】', ' · 需你回复】')}${oneLine(label)}`]
  const head = oneLine(header)
  lines.push(oneLine(head === '' ? `问题：${oneLine(question)}` : `问题：[${head}] ${oneLine(question)}`))
  // With a document link the card keeps a brief; without one it keeps the longer
  // background, because that is the only place the reasoning can live.
  const detailText = link === '' ? oneLine(stripMarkdown(detail)) : ''
  if (detailText !== '') lines.push(detailText)
  // Pass the question so a background sentence that merely restates it is dropped.
  const contextText = condense(context, link === '' ? QUESTION_CONTEXT_MAX : QUESTION_BRIEF_MAX, { question })
  if (contextText !== '') lines.push(`背景：${contextText}`)

  const hint = multiSelect
    ? '回复序号（多选用 1,3），也可直接回复文字。'
    : '回复序号，也可直接回复文字。'
  // One line is reserved for the link when there is one.
  const budget = 8 - lines.length - 1 - (link === '' ? 0 : 1)
  if (options.length > 0) {
    const shown = options.length > budget ? Math.max(1, budget - 1) : options.length
    options.slice(0, shown).forEach((option, index) => {
      const description = oneLine(option?.description)
      const line = `${index + 1}) ${oneLine(option?.label)}${description === '' ? '' : ` — ${description}`}`
      lines.push(truncate(line, OPTION_MAX))
    })
    if (options.length > shown) lines.push(`…另有 ${options.length - shown} 项，回复序号前请到网页查看`)
  }
  lines.push(hint)
  if (link !== '') lines.push(`详情：${link}`)
  return lines.join('\n')
}

/** `【审批 · 需你确认】`: one-line command, optional risk, fixed reply hint. */
export function renderApproval({ label, command, risk, argsChars = 120 } = {}) {
  const lines = [`${PREFIX.approval.replace('】', ' · 需你确认】')}${oneLine(label)}`]
  lines.push(`命令：${truncate(oneLine(stripMarkdown(command, { keepCode: true })), Math.max(40, Number(argsChars) || 120))}`)
  const riskText = truncate(oneLine(stripMarkdown(risk)), 80)
  if (riskText !== '') lines.push(`风险：${riskText}`)
  lines.push('回复 1 批准 / 2 拒绝')
  return lines.join('\n')
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0) / 1000)
  const minutes = Math.floor(total / 60)
  const seconds = Math.round(total % 60)
  return minutes > 0 ? `${minutes}m${seconds}s` : `${seconds}s`
}

/**
 * Tool-call and file counts are deliberately absent from every card.
 *
 * They describe my施工量, not what the reader needs to know, and on a phone they
 * crowded out the conclusion. The daily document still records them.
 */
function durationOf(durationMs) {
  return Number(durationMs) > 0 ? `时间 ${formatDuration(durationMs)}` : undefined
}

/** The point that actually needs the person, chosen before prose so it is seen. */
/**
 * The decisions a turn leaves to the reader, at most two.
 *
 * `todo` is one model-written field, and it sometimes carries two questions joined by
 * `；` — "确认两点：试跑归档是否直接删掉；流程文档…". One line of that cannot be
 * answered from a phone: the reader would have to type a sentence. Split and number
 * them so a bare `1` answers the first.
 */
export function decisionsOf(todo) {
  const text = oneLine(stripMarkdown(todo))
  if (text === '') return []
  return text
    .split(/[；;\n]+/u)
    .map((part) => truncate(oneLine(part).replace(/^[\s、,，]+/u, ''), 80))
    .filter((part) => part !== '')
    .slice(0, 2)
}

/**
 * `【完成】` / `【完成 · 需你决定】`: one-line conclusion, up to five bullets, the
 * decision, and the full body link on its own untouched line.
 *
 * Every bullet gets its own line. Packing them into one `；`-joined sentence was
 * what made the card unreadable on a phone: four items became a 150-character wall
 * with no visual break, and nothing said what the turn actually changed.
 */
export function renderTurnEnd({ label, durationMs = 0, headline, points = [], todo, docUrl } = {}) {
  const decisions = decisionsOf(todo)
  const took = Number(durationMs) > 0 ? ` · ${formatDuration(durationMs)}` : ''
  const header = decisions.length === 0
    ? `${PREFIX.done}${oneLine(label)}${took}`
    : `${PREFIX.done.replace('】', ' · 需你决定】')}${oneLine(label)}${took}`
  const lines = [header]

  const conclusion = truncate(oneLine(stripMarkdown(headline)), HEADLINE_MAX)
  if (conclusion !== '') lines.push(`一句话：${conclusion}`)

  const done = points
    .slice(0, POINTS_IN_CARD)
    .map((point) => truncate(oneLine(stripMarkdown(point)), POINT_MAX))
    .filter((point) => point !== '')
  for (const point of done) lines.push(`· ${point}`)
  if (points.length > POINTS_IN_CARD) lines.push(`· 另有 ${points.length - POINTS_IN_CARD} 项见详情`)

  // One decision stays on the label's line; several get numbers so a bare digit
  // answers them without typing a sentence.
  if (decisions.length === 1) lines.push(`要你决定：${decisions[0]}`)
  else if (decisions.length > 1) {
    lines.push('要你决定：')
    decisions.forEach((decision, index) => lines.push(`  ${index + 1}) ${decision}`))
  }
  const link = oneLine(docUrl)
  if (link !== '') lines.push(`详情：${link}`)
  return lines.join('\n')
}

/** `【失败】`: what broke, next step, full body link. */
export function renderFailure({ label, durationMs = 0, tools = 0, reason, todo, docUrl } = {}) {
  const lines = [`${PREFIX.failed}${oneLine(label)}`]
  const facts = durationOf(durationMs)
  if (facts !== undefined) lines.push(facts)
  lines.push(`原因：${truncate(oneLine(stripMarkdown(reason, { keepCode: true })), 120)}`)
  const next = truncate(oneLine(stripMarkdown(todo)), 80)
  if (next !== '') lines.push(`下一步：${next}`)
  const link = oneLine(docUrl)
  if (link !== '') lines.push(`详情：${link}`)
  return lines.join('\n')
}
