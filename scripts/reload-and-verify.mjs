#!/usr/bin/env node
/**
 * Reloads the plugin and verifies the result in the same step.
 *
 * Reloading used to be a separate act from checking, which is why several defects
 * shipped: the reload succeeded, nothing confirmed what the next messages looked
 * like, and the failure only surfaced when the reader noticed. This script makes
 * "reloaded" and "verified" the same operation:
 *
 *   1. note the current plugin start time (relay.lock)
 *   2. touch the profile config — the config watcher reloads the plugin through
 *      DSH's own HMR queue, which is the only path that works while a turn is
 *      running (plugin_manager rejects nested HMR transactions)
 *   3. wait for relay.lock to advance, so a silent no-op is caught
 *   4. audit every message sent since the reload, and the document structure
 *
 * Usage:
 *   node scripts/reload-and-verify.mjs            # reload + both audits
 *   node scripts/reload-and-verify.mjs --no-doc   # skip the document audit
 *   node scripts/reload-and-verify.mjs --dry-run  # show what would run
 *
 * Exit codes: 0 = reloaded and both audits clean, 1 = an audit failed,
 * 2 = the reload itself failed (lock never advanced).
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const LOCK = join(homedir(), '.dsh', 'dsh-feishu-relay', 'relay.lock')
const PATCH = join(homedir(), '.dsh', 'profiles', 'web', 'cordis.patch.yml')
const TIMEOUT_MS = 45_000
const POLL_MS = 500

function readLock() {
  if (!existsSync(LOCK)) return undefined
  try {
    return JSON.parse(readFileSync(LOCK, 'utf8'))
  } catch {
    return undefined
  }
}

/** Epoch ms → local ISO with offset, the shape lark-cli accepts for --start-time. */
function localIso(ms) {
  const date = new Date(ms)
  const pad = (value) => String(value).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const absolute = Math.abs(offset)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`
}

function touchConfig(reason) {
  const text = readFileSync(PATCH, 'utf8')
  const stamp = `# relay 配置同步：${new Date().toISOString()}（${reason}）`
  const next = text.replace(/^# relay 配置同步：.*\n/, '')
  writeFileSync(PATCH, `${stamp}\n${next}`)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForReload(previous) {
  const deadline = Date.now() + TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(POLL_MS)
    const lock = readLock()
    if (lock !== undefined && (previous === undefined || lock.at !== previous)) return lock
  }
  return undefined
}

function runAudit(script, args) {
  const result = spawnSync(process.execPath, [join('scripts', script), ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return { code: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() }
}

async function main() {
  const argv = process.argv.slice(2)
  const dryRun = argv.includes('--dry-run')
  const skipDoc = argv.includes('--no-doc')

  const before = readLock()
  console.log(`重载前 relay.lock：${before === undefined ? '（无）' : `${before.at} pid=${before.pid}`}`)
  if (dryRun) {
    console.log(`将触碰 ${PATCH}，等待最多 ${TIMEOUT_MS} ms，然后运行 audit:messages 与 audit:doc`)
    return 0
  }

  touchConfig('reload-and-verify')
  console.log('已触碰 profile 配置，等待插件重载…')
  const after = await waitForReload(before?.at)
  if (after === undefined) {
    console.error(`重载未发生：${TIMEOUT_MS} ms 内 relay.lock 没有更新`)
    return 2
  }
  console.log(`重载完成：at=${after.at} pid=${after.pid}`)

  // Two seconds of slack so a message that landed during the reload is still checked.
  const since = localIso(after.at - 2000)
  const messages = runAudit('audit-messages.mjs', ['--since', since, '--strict'])
  console.log('\n===== audit:messages =====')
  console.log(messages.output)

  let docCode = 0
  if (!skipDoc) {
    const doc = runAudit('audit-doc.mjs', ['--strict'])
    docCode = doc.code
    console.log('\n===== audit:doc =====')
    console.log(doc.output)
  }

  const failed = [messages.code !== 0 ? 'audit:messages' : undefined, docCode !== 0 ? 'audit:doc' : undefined].filter(Boolean)
  if (failed.length > 0) {
    console.log(`\n校验未通过：${failed.join(' / ')}`)
    return 1
  }
  console.log('\n重载后校验通过')
  return 0
}

main().then((code) => { process.exitCode = code }).catch((error) => {
  console.error(String(error))
  process.exitCode = 2
})
