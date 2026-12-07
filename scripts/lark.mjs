/**
 * Shared lookups for the audit scripts: where lark-cli is, and who the relay
 * speaks for.
 *
 * Both scripts used to hardcode the author's checkout path for the pnpm store and
 * a single profile name, so they only ran on the machine they were written on.
 * The plugin itself already knows how to find the CLI, so these helpers reuse that
 * resolver instead of repeating its rules.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveLarkCli as resolveFromPlugin } from '../src/lark-cli.js'

/** The DSH home the running plugin uses. */
export function dshHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

/**
 * Profile directories to search, most specific first.
 *
 * `DSH_PROFILE_DIR` names the profile that launched this Host, so it wins over a
 * directory scan; the scan keeps `--strict` usable from a plain shell.
 */
export function profileDirs() {
  const found = []
  const explicit = process.env.DSH_PROFILE_DIR
  if (explicit !== undefined && existsSync(join(explicit, 'package.json'))) found.push(explicit)
  const root = join(dshHome(), 'profiles')
  if (existsSync(root)) {
    for (const name of readdirSync(root)) {
      const dir = join(root, name)
      if (found.includes(dir)) continue
      if (existsSync(join(dir, 'package.json'))) found.push(dir)
    }
  }
  return found
}

/**
 * The private conversation the plugin has been sending to.
 *
 * Nobody configures this id: the first send to the owner's open id creates the
 * conversation, and the plugin records the id it reported. Reading it from the
 * plugin's own state keeps the audit pointed at the same thread the person sees.
 *
 * @returns the chat id, or '' before the first message has been sent.
 */
export function discoverChatId({ stateDir = join(dshHome(), 'dsh-feishu-relay') } = {}) {
  const file = join(stateDir, 'state.json')
  if (!existsSync(file)) return ''
  try {
    const chatId = JSON.parse(readFileSync(file, 'utf8'))?.chatId
    return typeof chatId === 'string' && /^oc_[A-Za-z0-9]+$/.test(chatId) ? chatId : ''
  } catch {
    return ''
  }
}

/**
 * The lark-cli executable, resolved the way the plugin resolves it.
 *
 * @returns the absolute path, or undefined.
 */
export function resolveCli({ env = process.env, dirs = profileDirs() } = {}) {
  const explicit = String(env.LARK_CLI ?? '').trim()
  if (explicit !== '' && existsSync(explicit)) return explicit
  const anchors = [new URL('../package.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')]
    .concat(dirs.map((dir) => join(dir, 'package.json')))
    .filter((anchor) => existsSync(anchor))
  const resolved = resolveFromPlugin({ anchors })
  return resolved.path
}

/**
 * Where to suggest looking when discovery fails.
 *
 * @returns a sentence naming what was searched, so the advice matches the machine.
 */
export function ownerHint(dirs = profileDirs()) {
  const where = dirs.length === 0 ? '未找到任何 profile' : `已查：${dirs.join(' / ')}`
  return `还没有可审计的会话：请先在插件页用 @deepseek-ai/dsh-feishu 登录飞书，并让任务跑一轮（首条消息会记下会话）；也可用 --chat-id 指定（${where}）`
}
