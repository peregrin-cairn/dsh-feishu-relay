/**
 * Keeps the full body of a turn in one Feishu document per session per day.
 *
 * Why a document instead of a longer message: the chat log showed 73% of all bot
 * characters were raw Markdown the phone cannot render, and 114 turn-ends in six
 * days. One document per session per day collapses that to a handful of files
 * and gives the notification a single readable link.
 *
 * Documents are created with `--as user` on purpose: a bot-owned document belongs
 * to the app and the person cannot open it from their phone.
 */

import { formatDuration, oneLine, truncate } from './format.js'

const TITLE_MAX = 80
const DEFAULT_SECTION_CHARS = 8000

/** Returns the fence marker (` ``` ` / `~~~`) a line starts with, if any. */
function fenceMarker(line) {
  const match = /^\s*(`{3,}|~{3,})/.exec(String(line))
  return match === null ? undefined : { char: match[1][0], length: match[1].length }
}

function isFenceClose(fence, marker) {
  return marker !== undefined && marker.char === fence.char && marker.length >= fence.length
}

/** `DSH 值守 · <session> · YYYY-MM-DD`. */
export function dailyDocTitle({ sessionTitle, date } = {}) {
  const suffix = ` · ${oneLine(date)}`
  const prefix = 'DSH 值守 · '
  const room = Math.max(8, TITLE_MAX - prefix.length - suffix.length)
  return `${prefix}${truncate(oneLine(sessionTitle) || '会话', room)}${suffix}`
}

/**
 * `DSH 值守 · <session> · <short id> [part]`: one document per conversation.
 *
 * The id suffix is what keeps two conversations with the same workspace name apart;
 * without it they would append into the same document. A rolled document adds its
 * part number so the previous part stays findable by title.
 */
export function sessionDocTitle({ sessionTitle, shortId, part = 1 } = {}) {
  const tail = Number(part) > 1 ? ` ${Number(part)}` : ''
  const suffix = ` · ${oneLine(shortId)}${tail}`
  const prefix = 'DSH 值守 · '
  const room = Math.max(8, TITLE_MAX - prefix.length - suffix.length)
  return `${prefix}${truncate(oneLine(sessionTitle) || '会话', room)}${suffix}`
}

/**
 * Whether the current document has taken enough sections to start another.
 *
 * Keyed on sections rather than characters: the vendor publishes no size limit, while
 * turns are countable. A budget of 0 means no rolling.
 */
export function shouldRoll(sections, budget) {
  const limit = Number(budget)
  if (!Number.isFinite(limit) || limit <= 0) return false
  return Number(sections) >= limit
}

/**
 * The document section for one question: the card asks, this holds the reasoning.
 *
 * Nothing here is squeezed. The card's background is capped at a couple of sentences
 * so it fits a phone screen, while this keeps the whole excerpt and every option, so
 * a decision made from the document has what the card had to drop.
 *
 * @param at - the section stamp, `YYYY-MM-DD HH:MM:SS`.
 * @param question - `{ header, question, detail, options }` as the host sent it.
 * @param context - the assistant text the question was built on.
 */
export function questionSection({ at, question = {}, context } = {}) {
  const lines = [`## ${oneLine(at)} 提问`]
  const head = oneLine(question.header)
  const asked = oneLine(question.question)
  lines.push('')
  lines.push(head === '' ? `问题：${asked}` : `问题：[${head}] ${asked}`)
  const detail = String(question.detail ?? '').trim()
  if (detail !== '') {
    lines.push('')
    lines.push(detail)
  }
  const background = String(context ?? '').trim()
  if (background !== '') {
    lines.push('')
    lines.push('背景：')
    lines.push('')
    lines.push(background)
  }
  const options = Array.isArray(question.options) ? question.options : []
  if (options.length > 0) {
    lines.push('')
    lines.push('选项：')
    lines.push('')
    options.forEach((option, index) => {
      const label = oneLine(option?.label)
      const description = oneLine(option?.description)
      lines.push(`${index + 1}. ${label}${description === '' ? '' : ` — ${description}`}`)
    })
  }
  return `${lines.join('\n')}\n`
}

/** lark-cli argv for creating the daily document. */
export function buildCreateArgs({ title, content, folderToken } = {}) {
  const args = [
    'docs', '+create',
    '--as', 'user',
    '--doc-format', 'markdown',
    '--title', String(title ?? ''),
    '--content', String(content ?? ''),
    // Without --json the CLI prints human text and `run()` cannot parse it —
    // exactly how the first live run silently produced no document.
    '--json',
  ]
  if (oneLine(folderToken) !== '') args.push('--parent-token', oneLine(folderToken))
  return args
}

/** lark-cli argv for appending one section to the daily document. */
export function buildAppendArgs({ docToken, content } = {}) {
  return [
    'docs', '+update',
    '--as', 'user',
    '--command', 'append',
    '--doc-format', 'markdown',
    '--doc', String(docToken ?? ''),
    '--content', String(content ?? ''),
    '--json',
  ]
}

/**
 * lark-cli argv for inserting one section at the top of the document body.
 *
 * `--block-id 0` means "document start", which puts the newest section first
 * without rewriting the whole page — an `append` would bury it at the bottom.
 */
export function buildInsertTopArgs({ docToken, content } = {}) {
  return [
    'docs', '+update',
    '--as', 'user',
    '--command', 'block_insert_after',
    '--block-id', '0',
    '--doc-format', 'markdown',
    '--doc', String(docToken ?? ''),
    '--content', String(content ?? ''),
    '--json',
  ]
}

/**
 * `文档URL#block_id` opens the document at that block.
 *
 * Feishu restores a document to wherever the reader last was, so a bare link can
 * land anywhere in a page that grows all day; the fragment is what makes the
 * notification point at the new section instead of the old scroll offset.
 */
export function buildAnchorUrl(docUrl, blockId) {
  const base = String(docUrl ?? '').split('#')[0]
  const id = oneLine(blockId)
  if (base === '' || id === '') return base
  return `${base}#${id}`
}

/**
 * The stamp a section starts with, or `''`.
 *
 * A session-scoped document outlives a day, so new headings carry the date as well:
 * `## 2026-12-08 15:30:42`. Documents written before that change keep their bare
 * `## 15:30:42`, and both forms have to be readable.
 */
export function clockOfSection(section) {
  const match = String(section ?? '').match(/^## ((?:\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}(?::\d{2})?)(?: \S+)?\s*$/m)
  return match === null ? '' : match[1]
}

/**
 * Finds the heading block whose text is exactly `text`.
 *
 * Matching the rendered text rather than "the first h2" is what keeps a snippet
 * from being mistaken for the section: a `## 15:30:42` inside a fenced block is a
 * `<code>` line, never an `<h2>`.
 */
export function findHeadingBlockId(xml, text) {
  const wanted = oneLine(text)
  if (wanted === '') return undefined
  const pattern = /<h([1-6])\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/g
  for (const match of String(xml ?? '').matchAll(pattern)) {
    if (oneLine(match[3]) === wanted) return match[2]
  }
  return undefined
}

/**
 * The query Feishu search can actually match.
 *
 * A full document title matches nothing (its word shape is too specific), while
 * the stable prefix plus the date returns the day's documents. The exact-title
 * check still runs locally on the results.
 */
export function searchQueryFor(title) {
  const parts = plainTitle(title).split(' · ').filter((part) => part !== '')
  if (parts.length < 2) return parts.join(' ') || plainTitle(title)
  return `${parts[0]} ${parts[parts.length - 1]}`
}

/** lark-cli argv for finding a document by title as the current user. */
export function buildSearchArgs({ title } = {}) {
  return ['docs', '+search', '--query', searchQueryFor(title), '--as', 'user', '--json']
}

/** Strips the `<h>`/`<b>` highlight markers the search API embeds in titles. */
function plainTitle(value) {
  return String(value ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
}

/**
 * Finds the document this session already uses for the day.
 *
 * Reloads, a wiped state file or a manual `state.json` edit all make the stored
 * token unavailable, and the naive fallback is to create another document with
 * the same title. Searching by the exact title and reusing the **oldest** match
 * keeps one canonical document per session per day; duplicates created earlier
 * are left alone rather than deleted.
 */
export function pickDocByTitle(results, title) {
  const wanted = plainTitle(title)
  if (wanted === '' || !Array.isArray(results)) return undefined
  const matches = results
    .filter((item) => plainTitle(item?.title_highlighted) === wanted)
    .map((item) => ({
      token: item?.result_meta?.token,
      url: item?.result_meta?.url,
      createdAt: String(item?.result_meta?.create_time_iso ?? ''),
    }))
    .filter((item) => typeof item.token === 'string' && item.token !== '')
  if (matches.length === 0) return undefined
  matches.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  return { token: matches[0].token, url: matches[0].url }
}

/**
 * How many rounds a document already holds.
 *
 * When the plugin adopts a document it did not create in this process — the
 * normal case after a reload or a duplicate cleanup — the next section must
 * continue the numbering instead of restarting at 1.
 */
export function countRounds(markdown) {
  // A fenced snippet may quote the heading it is describing ("## 第 1 轮"); those
  // lines are code, not sections, and counting them would jump the numbering.
  let fence
  let max = 0
  for (const line of String(markdown ?? '').split('\n')) {
    const marker = fenceMarker(line)
    if (fence === undefined && marker !== undefined) { fence = marker; continue }
    if (fence !== undefined) {
      if (isFenceClose(fence, marker)) fence = undefined
      continue
    }
    const heading = line.match(/^## 第 (\d+) 轮/)
    if (heading === null) continue
    const value = Number(heading[1])
    if (Number.isFinite(value)) max = Math.max(max, value)
  }
  return max
}

function deepFind(value, key, depth = 0) {
  if (depth > 4 || value === null || typeof value !== 'object') return undefined
  if (typeof value[key] === 'string' && value[key] !== '') return value[key]
  for (const child of Object.values(value)) {
    const found = deepFind(child, key, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * Reads the document token/url out of a CLI response.
 *
 * The exact response envelope is not pinned by the CLI docs, so this looks for
 * the known keys anywhere in the tree and synthesizes the URL when only the token
 * came back. Returning undefined is a supported outcome: the caller then falls
 * back to a message without a document link.
 */
export function extractDocRef(response) {
  if (response === null || typeof response !== 'object') return undefined
  const token = deepFind(response, 'document_id') ?? deepFind(response, 'documentId') ?? deepFind(response, 'token')
  const url = deepFind(response, 'url')
  if (token !== undefined) {
    return { token, url: url ?? `https://feishu.cn/docx/${token}` }
  }
  if (url === undefined) return undefined
  const guess = url.split('/').filter((part) => part !== '').pop()
  return guess === undefined ? undefined : { token: guess, url }
}

const pad2 = (value) => String(value).padStart(2, '0')

/**
 * Local calendar date, `YYYY-MM-DD`.
 *
 * `toISOString()` is UTC: at 00:00–08:00 in UTC+8 it names the previous day, so the
 * daily document would roll over at the wrong moment and the title could disagree
 * with the reader's clock.
 */
export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/**
 * Local clock time. Seconds by default — two turns can end inside the same minute,
 * and the section heading is the only thing telling them apart.
 */
export function localClock(date = new Date(), { seconds = true } = {}) {
  const head = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  return seconds ? `${head}:${pad2(date.getSeconds())}` : head
}

/**
 * Local date and clock together: `2026-12-08 15:30:42`.
 *
 * The section heading of a session-scoped document, which can hold weeks of turns.
 */
export function localStamp(date = new Date()) {
  return `${localDate(date)} ${localClock(date)}`
}

/**
 * Pushes every heading in the body down two levels.
 *
 * The turn heading owns `##`; without this the assistant's own `#`/`##` headings
 * sit at the same level and the document reads as one long list of peer sections
 * with no visible turn boundaries.
 */
export function demoteHeadings(body, levels = 2) {
  const source = String(body ?? '').split('\n')
  const out = []
  // A fenced block is verbatim content: a shell comment or a YAML heading line
  // inside it must not be rewritten, or the snippet stops being what the turn ran.
  let fence
  for (const line of source) {
    const marker = fenceMarker(line)
    if (fence === undefined && marker !== undefined) {
      fence = marker
      out.push(line)
      continue
    }
    if (fence !== undefined) {
      if (isFenceClose(fence, marker)) fence = undefined
      out.push(line)
      continue
    }
    const heading = line.match(/^(#{1,6})(\s+)/)
    if (heading === null) {
      out.push(line)
      continue
    }
    const depth = Math.min(6, heading[1].length + levels)
    out.push(`${'#'.repeat(depth)}${line.slice(heading[1].length)}`)
  }
  return out.join('\n')
}

/**
 * Lands the shallowest heading in the body on `###`.
 *
 * A fixed shift cannot do this: bodies that start at `#` collide with the turn
 * heading, and bodies that start at `####` waste the levels in between. Aligning
 * to an absolute depth keeps the relative structure and makes the Feishu outline
 * pane usable instead of a flat list of peers.
 */
export function alignHeadings(body, target = 3) {
  const source = String(body ?? '').split('\n')
  const depths = []
  let fence
  for (const line of source) {
    const marker = fenceMarker(line)
    if (fence === undefined && marker !== undefined) { fence = marker; continue }
    if (fence !== undefined) {
      if (isFenceClose(fence, marker)) fence = undefined
      continue
    }
    const heading = line.match(/^(#{1,6})\s+/)
    if (heading !== null) depths.push(heading[1].length)
  }
  if (depths.length === 0) return String(body ?? '')
  return demoteHeadings(body, Math.max(0, Number(target) || 3) - Math.min(...depths))
}

/** Short, process-only paragraphs: "我先看一下", "确认了，这是真 bug。". */
const PROCESS_ONLY = /^(我|你|咱们|我们)先|让我|我先|确认一下|确认了|你说了|你说到|好的|是的|明白了|稍等|收到，|我看一下/

/**
 * Applies `transform` to the prose between fenced blocks, leaving code verbatim.
 *
 * Paragraph-level passes must not see a fenced block as a paragraph: a snippet
 * with a blank line in it would be split and any dropped half would unbalance the
 * fences, turning the rest of the page into code (or code into page text).
 */
function mapProse(body, transform) {
  const out = []
  let prose = []
  let fence
  const flush = () => {
    if (prose.length === 0) return
    out.push(transform(prose.join('\n')))
    prose = []
  }
  for (const line of String(body ?? '').split('\n')) {
    const marker = fenceMarker(line)
    if (fence === undefined && marker !== undefined) {
      flush()
      fence = marker
      out.push(line)
      continue
    }
    if (fence !== undefined) {
      out.push(line)
      if (isFenceClose(fence, marker)) fence = undefined
      continue
    }
    prose.push(line)
  }
  flush()
  return out.join('\n')
}

/** Flattened paragraph used for prefix comparison against a summary point. */
function comparable(text) {
  return oneLine(String(text ?? '').replace(/\*\*|`/g, '')).replace(/[。，、：\s]/g, '')
}

/**
 * Drops body paragraphs the reader has already read.
 *
 * The turn body opens by restating whatever the summary says, so without this the
 * page shows every conclusion twice. `minChars` guards against deleting a
 * genuinely different paragraph that happens to share a short opening.
 */
export function dedupeParagraphs(body, points = [], { minChars = 8 } = {}) {
  const keys = points
    .map((point) => comparable(point).slice(0, 12))
    .filter((key) => key.length >= minChars)
  return mapProse(body, (prose) => prose
    .split(/\n{2,}/)
    .filter((block) => {
      const flat = comparable(block)
      if (keys.some((key) => flat.startsWith(key))) return false
      const trimmed = block.trim()
      if (trimmed.length < 80 && PROCESS_ONLY.test(trimmed)) return false
      return trimmed !== ''
    })
    .join('\n\n'))
}

/**
 * Keeps at most one emphasis per paragraph.
 *
 * Everything bold means nothing bold: the log had 63 emphases across five
 * sections, which is why no single line stood out.
 */
export function convergeBold(body) {
  return mapProse(body, (prose) => prose
    .split(/\n{2,}/)
    .map((block) => {
      if (/^\s*#{1,6}\s/.test(block)) return block
      let kept = false
      return block.replace(/\*\*([^*]+)\*\*/g, (whole, inner) => {
        if (kept) return inner
        kept = true
        return whole
      })
    })
    .join('\n\n'))
}

/**
 * Truncates a very long fenced block.
 *
 * Terminal dumps span dozens of lines and push the actual prose off the screen;
 * the first lines plus a count keep the evidence without drowning the page.
 */
export function trimLongFences(body, max = 15) {
  const out = []
  let open
  let buffer
  for (const line of String(body ?? '').split('\n')) {
    const marker = fenceMarker(line)
    if (open === undefined) {
      if (marker !== undefined) { open = marker; buffer = [line]; continue }
      out.push(line)
      continue
    }
    if (isFenceClose(open, marker)) {
      const inner = buffer.slice(1)
      if (inner.length <= max) {
        out.push(...buffer, line)
      } else {
        out.push(buffer[0], ...inner.slice(0, max), '', `…（另有 ${inner.length - max} 行输出）`, line)
      }
      buffer = undefined
      open = undefined
      continue
    }
    buffer.push(line)
  }
  if (open !== undefined && buffer !== undefined) out.push(...buffer)
  return out.join('\n')
}

/** Collapses blank-line runs and trailing spaces left behind by the passes above. */
function collapseBlank(text) {
  return String(text ?? '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * One turn, rendered as a self-contained block:
 * `## HH:MM:SS`, a facts line, numbered points, the decision, then details.
 *
 * The heading is a timestamp rather than "第 N 轮": sections are inserted newest
 * first, so numbering would run backwards down the page, and a clock time answers
 * "when" directly. `round` is accepted and ignored for callers that still pass it.
 */
export function sectionMarkdown({
  at,
  round: _ignoredRound,
  durationMs = 0,
  tools = 0,
  files = 0,
  points = [],
  todo,
  body,
  maxChars = DEFAULT_SECTION_CHARS,
} = {}) {
  const stamp = oneLine(at)
  const lines = [stamp === '' ? '##' : `## ${stamp}`]

  const facts = []
  if (Number(durationMs) > 0) facts.push(`耗时 ${formatDuration(durationMs)}`)
  if (Number(tools) > 0) facts.push(`工具 ${Number(tools)} 次`)
  if (Number(files) > 0) facts.push(`文件 ${Number(files)}`)
  if (facts.length > 0) lines.push('', facts.join(' ｜ '))

  const cleanPoints = points.map((point) => oneLine(point)).filter((point) => point !== '')
  if (cleanPoints.length > 0) {
    lines.push('', '**要点**', '')
    cleanPoints.forEach((point, index) => lines.push(`${index + 1}. ${point}`))
  }

  const decision = oneLine(todo)
  if (decision !== '') lines.push('', '**待你决定**', '', decision)

  const text = String(body ?? '').trim()
  if (text !== '') {
    const limit = Math.max(200, Number(maxChars) || DEFAULT_SECTION_CHARS)
    const cleaned = trimLongFences(convergeBold(alignHeadings(dedupeParagraphs(text, cleanPoints))))
    const rendered = cleaned.length > limit ? `${cleaned.slice(0, limit)}\n\n…（正文已截断）` : cleaned
    if (rendered !== '') lines.push('', '**细节**', '', rendered)
  }
  return collapseBlank(lines.join('\n'))
}

/**
 * Creates or appends the daily section.
 *
 * @returns `{ token, url, appended }` on success, `undefined` when no document
 *   could be created; an append failure keeps the existing link and reports
 *   `appended: false` so the notification can still point somewhere useful.
 */
export async function publishTurnSection({
  runCli,
  docToken,
  docUrl,
  title,
  section,
  folderToken,
  onError,
  position = 'top',
} = {}) {
  const report = (error) => {
    try { onError?.(error instanceof Error ? error.message : String(error)) } catch { /* reporting must not throw */ }
  }
  /** Deep link to the section that was just written; undefined when unavailable. */
  const anchorOf = async (base, clock, token = docToken) => {
    if (clock === '') return undefined
    try {
      const drawn = await runCli(['docs', '+fetch', '--doc', oneLine(token), '--detail', 'with-ids', '--as', 'user', '--json'])
      const blockId = findHeadingBlockId(drawn?.data?.document?.content, clock)
      return blockId === undefined ? undefined : buildAnchorUrl(base, blockId)
    } catch {
      return undefined
    }
  }
  if (typeof runCli !== 'function') return undefined
  if (oneLine(docToken) !== '') {
    const base = oneLine(docUrl) || `https://feishu.cn/docx/${oneLine(docToken)}`
    const clock = clockOfSection(section)
    try {
      // Newest first is the default: a day's page is read from the top.
      const args = position === 'end'
        ? buildAppendArgs({ docToken: oneLine(docToken), content: section })
        : buildInsertTopArgs({ docToken: oneLine(docToken), content: section })
      await runCli(args)
      // One extra read to learn the new heading's block id. Losing it only costs
      // the deep link, so a failure here must not fail the notification.
      const anchor = await anchorOf(base, clock)
      return { token: oneLine(docToken), url: base, appended: true, ...(anchor === undefined ? {} : { anchorUrl: anchor }) }
    } catch (error) {
      // Appending is best effort: the link the reader already has still works.
      report(error)
      return { token: oneLine(docToken), url: base, appended: false }
    }
  }
  try {
    const response = await runCli(buildCreateArgs({ title, content: section, folderToken }))
    const ref = extractDocRef(response)
    if (ref === undefined) {
      report(new Error('document created but its token/url could not be read from the CLI response'))
      return undefined
    }
    const anchor = await anchorOf(ref.url, clockOfSection(section), ref.token)
    return { token: ref.token, url: ref.url, appended: false, ...(anchor === undefined ? {} : { anchorUrl: anchor }) }
  } catch (error) {
    report(error)
    return undefined
  }
}
