#!/usr/bin/env node
/**
 * Audits the structure of the daily Feishu document.
 *
 * `audit:messages` covers what the reader sees in chat; this covers what they see
 * after tapping 详情. The failure modes are structural, so they are checked against
 * the real document rather than a rendered string: heading depth collapsed to peer
 * `####`s, sections in the wrong order, UTC timestamps, unbalanced code fences,
 * duplicated paragraphs, a summary that grew past five points.
 *
 * Rules are implemented here independently of `src/docs.js` on purpose — a rule that
 * shares the renderer's assumptions cannot catch the renderer's mistakes.
 *
 * Usage:
 *   node scripts/audit-doc.mjs                     # today's document, discovered by title
 *   node scripts/audit-doc.mjs --doc <token|url>
 *   node scripts/audit-doc.mjs --strict            # exit 1 on findings
 *
 * Exit codes: 0 = clean (or findings without --strict), 1 = findings with --strict,
 * 2 = could not run (no document found / lark-cli missing).
 */

import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { resolveCli } from './lark.mjs'

// A section may carry a tag after its stamp — `## 2026-12-08 15:30:42 提问` — because a
// question gets its own section so the card can stay short.
const CLOCK_LINE = /^## ((?:\d{4}-\d{2}-\d{2} )?\d{2}:\d{2}(?::\d{2})?)(?: \S+)?\s*$/
const ANY_H2 = /^## /
const DEEP_HEADING = /^#{5,6} /
const POINT_LINE = /^\d+\. /

/**
 * `HH:MM(:SS)` or `YYYY-MM-DD HH:MM(:SS)` → seconds since midnight.
 *
 * The date part is dropped here because callers compare within a day; `stampDate`
 * supplies the date when a document spans several.
 */
export function parseClock(text) {
  const match = String(text ?? '').match(/^(?:\d{4}-\d{2}-\d{2} )?(\d{2}):(\d{2})(?::(\d{2}))?$/)
  if (match === null) return undefined
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3] ?? 0)
  if (hours > 23 || minutes > 59 || seconds > 59) return undefined
  return hours * 3600 + minutes * 60 + seconds
}

/** The `YYYY-MM-DD` a section stamp starts with, or undefined for a bare clock. */
export function stampDate(text) {
  const match = String(text ?? '').match(/^(\d{4}-\d{2}-\d{2}) /)
  return match === null ? undefined : match[1]
}

/**
 * A comparable position for a stamp, so a document that spans days still orders.
 *
 * @returns a sortable number, or undefined when the stamp is not a clock.
 */
export function stampOrder(text) {
  const seconds = parseClock(text)
  if (seconds === undefined) return undefined
  const date = stampDate(text)
  if (date === undefined) return seconds
  const days = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000)
  return Number.isFinite(days) ? days * 86_400 + seconds : seconds
}

/**
 * Splits the document into sections on `## HH:MM(:SS)` lines, ignoring fenced code.
 *
 * @returns `{ clock, lines }[]` in document order (newest first in a healthy doc).
 */
export function splitSections(markdown) {
  const sections = []
  let current
  let fence
  let preamble = 0
  for (const line of String(markdown ?? '').split('\n')) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)
    if (fence === undefined && marker !== null) {
      fence = marker[1][0]
      current?.lines.push(line)
      continue
    }
    if (fence !== undefined) {
      current?.lines.push(line)
      if (marker !== null && marker[1][0] === fence) fence = undefined
      continue
    }
    const clock = line.match(CLOCK_LINE)
    if (clock !== null) {
      current = { clock: clock[1], lines: [] }
      sections.push(current)
      continue
    }
    if (current === undefined) preamble += 1
    else current.lines.push(line)
  }
  return sections
}

/** Non-empty prose paragraphs of a section, fenced blocks excluded. */
function paragraphsOf(lines) {
  const out = []
  let buffer = []
  let fence
  const flush = () => {
    const text = buffer.join(' ').trim()
    if (text !== '') out.push(text)
    buffer = []
  }
  for (const line of lines) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)
    if (fence === undefined && marker !== null) { flush(); fence = marker[1][0]; continue }
    if (fence !== undefined) {
      if (marker !== null && marker[1][0] === fence) fence = undefined
      continue
    }
    if (line.trim() === '') { flush(); continue }
    buffer.push(line.trim())
  }
  flush()
  return out
}

function countPoints(lines) {
  let inPoints = false
  let count = 0
  let fence
  for (const line of lines) {
    // A body that quotes the card skeleton would otherwise restart the count.
    const marker = line.match(/^\s*(`{3,}|~{3,})/)
    if (marker !== null) { fence = fence === undefined ? marker[1][0] : undefined; continue }
    if (fence !== undefined) continue
    const trimmed = line.trim()
    if (/^\*\*要点\*\*/.test(trimmed)) { inPoints = true; continue }
    if (/^\*\*(细节|待你决定)\*\*/.test(trimmed)) { inPoints = false; continue }
    if (inPoints && POINT_LINE.test(trimmed)) count += 1
  }
  return count
}

/**
 * Every structural problem in the document.
 *
 * @param now - injectable clock so the UTC heuristic is testable.
 * @returns string[]
 */
export function evaluateDocument(markdown, { now = new Date() } = {}) {
  const body = String(markdown ?? '')
  const lines = body.split('\n')
  const problems = []

  // Heading shape: every `##` outside a fence must be a clock.
  // `第 N 轮` is only a defect in a heading — prose and tables may legitimately
  // quote the old shape while explaining the rule.
  let fence
  const h2 = []
  let balanced = true
  for (const line of lines) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)
    if (marker !== null) { fence = fence === undefined ? marker[1][0] : undefined; continue }
    if (fence !== undefined) continue
    if (ANY_H2.test(line)) h2.push(line)
    if (/^#{1,6} .*第 \d+ 轮/.test(line)) problems.push('残留「第 N 轮」')
    if (DEEP_HEADING.test(line)) problems.push('标题层级过深（##### 及以上）')
  }
  if (fence !== undefined) balanced = false
  if (!balanced) problems.push('代码块围栏不成对')
  if (h2.some((line) => !CLOCK_LINE.test(line))) problems.push('小节标题不是时间戳')

  const sections = splitSections(body)
  if (sections.length === 0) return problems

  // Newest first: stamps must not increase down the page. A session-scoped document
  // holds several days, so the comparison includes the date when a stamp carries one.
  for (let index = 1; index < sections.length; index += 1) {
    const previous = stampOrder(sections[index - 1].clock)
    const current = stampOrder(sections[index].clock)
    // A mixed document cannot be ordered honestly; only compare like with like.
    const sameKind = (stampDate(sections[index - 1].clock) === undefined)
      === (stampDate(sections[index].clock) === undefined)
    if (sameKind && previous !== undefined && current !== undefined && current > previous) {
      problems.push('小节不是倒序（最新应在最上面）')
      break
    }
  }

  // A UTC timestamp reads as a whole offset behind the reader's clock. That only means
  // something for a stamp from today: a long-lived document legitimately ends days ago.
  const newest = parseClock(sections[0].clock)
  const newestDay = stampDate(sections[0].clock)
  const todayFloor = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const isToday = newestDay === undefined || newestDay === todayFloor
  if (newest !== undefined && isToday) {
    const localSeconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()
    const driftHours = Math.abs(localSeconds - newest) / 3600
    if (driftHours >= 2 && driftHours <= 10) {
      problems.push('最新小节时间与本地时间差约 8 小时，可能写的是 UTC')
    }
  }

  if (sections.some((section) => countPoints(section.lines) > 3)) problems.push('要点超过 3 条')

  const empty = sections.some((section) => section.lines.map((line) => line.trim()).filter((line) => line !== '').length === 0)
  if (empty) problems.push('存在只有标题没有内容的小节')

  // The same paragraph twice means the de-duplication pass stopped working.
  const seen = new Map()
  for (const section of sections) {
    for (const paragraph of paragraphsOf(section.lines)) {
      if (paragraph.length < 20) continue
      const key = paragraph.replace(/\s+/g, '')
      if (seen.has(key)) { problems.push('小节之间有完全重复的段落'); return problems }
      seen.set(key, section.clock)
    }
  }
  return problems
}

function parseArgs(argv) {
  const options = { strict: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--strict') options.strict = true
    else if (arg === '--doc') options.doc = argv[++index]
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log('node scripts/audit-doc.mjs [--doc token] [--strict]')
    return 0
  }
  const cli = resolveCli()
  if (cli === undefined) {
    console.error('找不到 lark-cli：设置 LARK_CLI 指向可执行文件')
    return 2
  }
  const run = (args) => {
    const out = spawnSync(cli, args, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
    if (out.status !== 0) throw new Error(`lark-cli ${args[1]} exited ${out.status}: ${String(out.stderr).slice(0, 300)}`)
    return JSON.parse(out.stdout)
  }

  let token = options.doc
  if (token === undefined) {
    const date = new Date()
    const pad = (value) => String(value).padStart(2, '0')
    const today = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    const title = `DSH 值守 · 会话 · ${today}`
    const found = run(['docs', '+search', '--query', `DSH 值守 ${today}`, '--as', 'user', '--json'])
      .data.results
      .map((item) => ({
        token: item.result_meta.token,
        title: String(item.title_highlighted ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
        created: String(item.result_meta.create_time_iso ?? ''),
      }))
      .filter((item) => item.created.startsWith(today) && /·\s*\d{4}-\d{2}-\d{2}$/.test(item.title))
      .sort((a, b) => (a.created < b.created ? -1 : 1))
    if (found.length === 0) {
      console.error(`今天（${today}）还没有值守文档，无法检查。可用 --doc 指定。`)
      return 2
    }
    token = found[0].token
  }

  const markdown = String(run(['docs', '+fetch', '--doc', token, '--doc-format', 'markdown', '--as', 'user', '--json']).data.document.content)
  const problems = evaluateDocument(markdown)
  const sections = splitSections(markdown)

  console.log(`文档 ${token}`)
  console.log(`小节 ${sections.length} 个：${sections.map((s) => s.clock).join(' / ')}`)
  console.log(`字数 ${markdown.length}，行数 ${markdown.split('\n').length}\n`)
  if (problems.length === 0) {
    console.log('结构符合当前规则')
    return 0
  }
  for (const problem of problems) console.log(`FAIL  ${problem}`)
  return options.strict ? 1 : 0
}

const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  main().then((code) => { process.exitCode = code }).catch((error) => {
    console.error(String(error))
    process.exitCode = 2
  })
}
