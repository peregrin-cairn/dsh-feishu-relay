#!/usr/bin/env node
/**
 * Audits the messages the relay actually sent against the rules the renderers promise.
 *
 * Unit tests prove the renderers are correct; they do not prove the chat history is.
 * This script re-reads the real conversation and reports every message that would not
 * be produced by today's code — which is how the "工具 N 次" and one-line-wall problems
 * were confirmed fixed in practice rather than on paper.
 *
 * The rule checks are re-implemented here on purpose: sharing code with `src/format.js`
 * would make a rule's bug invisible to its own audit.
 *
 * Usage:
 *   node scripts/audit-messages.mjs                      # today, all messages
 *   node scripts/audit-messages.mjs --since 2026-12-06T14:00:00+08:00
 *   node scripts/audit-messages.mjs --strict             # exit 1 when any message fails
 *   node scripts/audit-messages.mjs --chat-id oc_xxx     # override the discovered chat
 *
 * Exit codes: 0 = no findings (or findings with --strict off), 1 = findings with
 * --strict, 2 = the audit could not run (no chat id, lark-cli missing, bad args).
 */

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url'
import { discoverChatId, ownerHint, resolveCli } from './lark.mjs'

/** Prefixes the relay is allowed to start a message with. */
const PREFIXED = /^【(值守|提问|审批|完成|失败|回执|总览|进度)[^】]*】/

/** Narration the question-background filter is supposed to remove. */
const NARRATION = /我先|让我|确认一下|你收到|你看|你可能|好的[，,]|收到[，,]|明白了/

/** A background block runs until the option list or the reply hint starts. */
const BACKGROUND_END = /^(\d+\)\s|回复序号|…另有)/

/** Message types that carry a background block, and everything else that must not. */
const HAS_BACKGROUND = new Set(['提问'])

const LIMITS = { 完成: 8, 提问: 8, 审批: 8, 回执: 4, 进度: 3, 值守: 6, 总览: 20, 失败: 8 }

/** The `背景：` block of a card, across the lines it actually spans. */
export function backgroundBlock(text) {
  const lines = String(text ?? '').split('\n')
  const start = lines.findIndex((line) => line.startsWith('背景：'))
  if (start < 0) return ''
  const block = [lines[start]]
  for (let index = start + 1; index < lines.length; index += 1) {
    if (BACKGROUND_END.test(lines[index])) break
    block.push(lines[index])
  }
  return block.join('\n')
}

/** Message type from its prefix; `旧格式` when it has none. */
export function messageType(text) {
  const match = String(text ?? '').match(PREFIXED)
  return match === null ? '旧格式' : match[1]
}

/**
 * Every rule violation in one message, as short human-readable labels.
 *
 * @returns string[] — empty means the message matches today's renderers.
 */
export function evaluateMessage(text) {
  const body = String(text ?? '')
  const lines = body.split('\n')
  const type = messageType(body)
  const problems = []

  // Rules that hold for every message, including the ones sent before the rewrite.
  if (body.includes('```')) problems.push('残留代码块标记')
  if (/\*\*/.test(body)) problems.push('残留 Markdown 加粗')
  if (/^\|.*\|/m.test(body)) problems.push('残留 Markdown 表格')
  if (/https?:\/\/\S*…/.test(body)) problems.push('链接被截断')

  // The rest describe today's card shapes, so they only apply to prefixed messages.
  if (type === '旧格式') return problems

  const limit = LIMITS[type]
  if (limit !== undefined && lines.length > limit) problems.push(`行数 ${lines.length} > ${limit}`)

  if (type === '完成') {
    if (/工具 \d+ 次/.test(body)) problems.push('出现工具调用次数')
    if (/文件 \d+/.test(body)) problems.push('出现文件数')
    if (/^做了什么：/m.test(body)) problems.push('仍用「做了什么」旧字段')
    if (!/^一句话：/m.test(body)) problems.push('缺一句话结论')
    if (/^做了什么：.*；/m.test(body)) problems.push('要点用 ； 串成一行')
  }

  if (type === '回执') {
    if (!/^【回执 · [^】]+】/.test(lines[0])) problems.push('标题缺动作词')
    if (lines.some((line) => line.startsWith('收到：') && line.length > 36)) problems.push('复述超过 32 字')
  }

  if (HAS_BACKGROUND.has(type)) {
    const block = backgroundBlock(body)
    if (block !== '' && NARRATION.test(block)) problems.push('背景含过程叙述')
    if (block.length > 210) problems.push(`背景 ${block.length} 字 > 200`)
  }

  return problems
}

function parseArgs(argv) {
  const options = { strict: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--strict') options.strict = true
    else if (arg === '--since') options.since = argv[++index]
    else if (arg === '--until') options.until = argv[++index]
    else if (arg === '--chat-id') options.chatId = argv[++index]
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function todayWindow() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  return { since: `${date}T00:00:00+08:00`, until: `${date}T23:59:59+08:00` }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log('node scripts/audit-messages.mjs [--since ISO] [--until ISO] [--chat-id oc_x] [--strict]')
    return 0
  }
  const cli = resolveCli()
  if (cli === undefined) {
    console.error('找不到 lark-cli：设置 LARK_CLI 指向可执行文件')
    return 2
  }
  // The conversation is the one the plugin itself sent to: nobody configures its id.
  const chatId = options.chatId ?? discoverChatId()
  if (chatId === '') {
    console.error(`找不到要读的会话：${ownerHint()}`)
    return 2
  }
  const window = todayWindow()
  const since = options.since ?? window.since
  const until = options.until ?? window.until

  const run = spawnSync(cli, [
    'im', '+chat-messages-list', '--chat-id', chatId,
    '--start-time', since, '--end-time', until,
    '--page-all', '--order', 'asc', '--as', 'bot', '--json',
  ], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  if (run.status !== 0) {
    console.error(`lark-cli 取消息失败（exit ${run.status}）：${String(run.stderr).slice(0, 300)}`)
    return 2
  }
  const messages = JSON.parse(run.stdout).data.messages.filter((m) => m.sender?.sender_type === 'app')

  const rows = messages.map((message) => {
    const text = String(message.content)
    return { time: message.create_time, type: messageType(text), problems: evaluateMessage(text), lines: text.split('\n') }
  })

  const failing = rows.filter((row) => row.problems.length > 0)
  console.log(`窗口 ${since} → ${until}`)
  console.log(`机器人消息 ${rows.length} 条，不合规 ${failing.length} 条\n`)

  const byRule = {}
  for (const row of failing) {
    for (const problem of row.problems) {
      byRule[problem] ??= { count: 0, last: row.time, sample: row.lines[0].slice(0, 44) }
      byRule[problem].count += 1
      if (row.time > byRule[problem].last) {
        byRule[problem].last = row.time
        byRule[problem].sample = row.lines[0].slice(0, 44)
      }
    }
  }
  for (const [rule, info] of Object.entries(byRule).sort((a, b) => b[1].count - a[1].count)) {
    console.log(`${String(info.count).padStart(4)} 条  ${rule.padEnd(22)} 最后 ${info.last}  ${info.sample}`)
  }
  if (failing.length === 0) console.log('全部消息都符合当前规则')

  return failing.length > 0 && options.strict ? 1 : 0
}

const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  main().then((code) => { process.exitCode = code }).catch((error) => {
    console.error(String(error))
    process.exitCode = 2
  })
}
