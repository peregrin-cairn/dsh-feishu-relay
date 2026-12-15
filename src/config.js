/**
 * Configuration contract for the relay.
 *
 * One field table drives two faces on the exported `Config`:
 *
 * - the **native Schemastery graph** (`type` / `meta` / `dict` / `inner` plus the
 *   `Symbol.for('schemastery')` marker) that DSH projects into a JSON Schema so the
 *   Plugins page can render a form;
 * - the **Standard Schema** face (`Config['~standard'].validate`) that Cordis runs
 *   before the plugin starts.
 *
 * Both are hand-built. `@deepseek-ai/schemastery` is a DSH-shipped package that is
 * *not* resolvable from this plugin's own directory — it is installed by path link,
 * so Node looks for `node_modules` beside the source, not beside the profile — and
 * a real dependency would break a plain directory install. The projector reads only
 * `type`, `meta`, `dict` and `inner`, so building the graph directly keeps the
 * plugin dependency-free. If the protocol ever changes, the form degrades to "no
 * schema" while `~standard` validation keeps working.
 */

const string = (description, extra = {}) => ({ type: 'string', meta: { description, ...extra } })
const boolean = (description, fallback) => ({ type: 'boolean', meta: { description, default: fallback } })
const number = (description, min, max, fallback) => ({ type: 'number', meta: { description, min, max, default: fallback } })
const strings = description => ({ type: 'array', inner: { type: 'string', meta: {} }, meta: { description } })
const choice = (description, values, fallback) => ({
  type: 'union',
  list: values.map(value => ({ type: 'const', value, meta: {} })),
  meta: { description, default: fallback },
})

/**
 * Every documented field, in the order the form should show them.
 *
 * Numbers carry the bounds the plugin relies on; booleans and enums carry their
 * defaults so a fresh install needs no account field: the owner is always the user
 * signed in through `@deepseek-ai/dsh-feishu`, and no setting can replace it.
 */
const FIELDS = {
  larkCli: string('lark-cli 绝对路径。留空时自动使用 profile 里 @deepseek-ai/dsh-feishu 安装的那份。'),
  cwd: string('工作目录，决定附件解析基准与 lark-cli 的 cwd。留空用 DSH 进程当前目录。'),
  stateDir: string('状态与日志目录。留空用 <DSH_HOME>/dsh-feishu-relay。'),
  watchedSessions: strings('预置值守的会话 ID，等价于对这些会话执行过 /relay on。'),
  safeCommands: strings('免审批的只读命令白名单（正则数组）。留空表示一律需要审批。'),
  bridgeUnwatched: boolean('未值守会话在没有网页客户端时是否也接管。保守用法设 false。', true),
  notifyOnTurnEnd: boolean('每轮结束时推送摘要。', true),
  notifyOnError: boolean('出现错误时推送。', true),
  attachFiles: boolean('把卡片里引用的工作区文件作为附件发到飞书。隐私相关。', true),
  interactiveCards: boolean('审批与单选提问发交互卡片按钮（需在飞书开发者后台开启 card.action.trigger 回调配置）；关闭后回退纯文本卡与引用回复。', true),
  approvalTimeoutMs: number('审批等待超时（毫秒）。', 1000, 86_400_000, 600_000),
  nativeTimeoutMs: number('原生卡片等待上限（毫秒）。', 1000, 86_400_000, 1_800_000),
  questionTimeoutMs: number('提问等待超时（毫秒）。0 表示不限时。', 0, 86_400_000, 0),
  fallbackDelayMs: number('原生卡片弹出后多久再推飞书（毫秒）。0 表示立即双推。', 0, 600_000, 0),
  maxPendingAgeMs: number('重启后视为过期的待回复请求年龄（毫秒）。', 1000, 86_400_000, 900_000),
  // Trimmed from 1200: the old default pushed the actual question and options
  // below a wall of quoted text on a phone.
  backgroundChars: number('提问卡背景信息的最大字符数（会先去掉 Markdown）。', 0, 100_000, 200),
  answerRetryCount: number('回答投递失败时的重试次数。', 1, 20, 3),
  approvalArgsChars: number('审批卡片里展示的命令参数字符数。', 80, 100_000, 800),
  webNoticeLimit: number('网页端每个会话保留的通知条数。容量按会话独立计算，一个忙碌会话不会挤掉另一个会话的历史。', 1, 1000, 200),
  identityCheckMs: number('多久复查一次飞书登录态（毫秒）。登录用户或应用变了就重启事件通道，登出则停用。', 10_000, 3_600_000, 60_000),
  webPollMs: number('网页端轮询间隔（毫秒）。', 500, 600_000, 2_000),
  webToastMs: number('网页端提示停留时长（毫秒）。', 1000, 600_000, 10_000),
  notifyDedupeMs: number('重复通知的抑制窗口（毫秒）。', 0, 3_600_000, 10_000),
  requestRetentionMs: number('请求记录保留时长（毫秒）。', 60_000, 31_536_000_000, 604_800_000),
  attachMaxFiles: number('单条卡片最多附带文件数。', 0, 20, 3),
  attachMaxFileBytes: number('单个附件大小上限（字节）。', 0, 104_857_600, 2_097_152),
  approvalTimeoutAction: choice('审批超时的处理方式。reject 拒绝（fail-closed），wait 继续等待。', ['reject', 'wait'], 'reject'),
  unknownArgsPolicy: choice('读不到工具调用参数时的处理方式。reject 拒绝，ask 转为追问。', ['reject', 'ask'], 'reject'),
  summaryMode: choice('轮次结束通知的摘要方式。digest 只用规则摘要；auto 长文本优先用宿主 LLM，失败/超时回退规则；off 不发摘要（只报状态行）。', ['digest', 'auto', 'off'], 'auto'),
  summaryMaxPoints: number('结束通知与日文档最多几条要点。', 1, 8, 3),
  summaryPointChars: number('每条要点的最大字符数。', 20, 200, 60),
  // 0 = every turn, which is what makes the document's 要点 read like conclusions
  // instead of restated prose. Set a positive value to spend tokens only on long turns.
  summaryMinCharsForLlm: number('正文超过多少字符才尝试 LLM 摘要（0 表示每次都试）。', 0, 100_000, 0),
  summaryLlmTimeoutMs: number('LLM 摘要超时（毫秒），超时立即回退规则摘要。', 500, 60_000, 8_000),
  docMode: choice('完整内容落在飞书文档。off 关闭；session 每个会话一份、过长自动分片（默认）；daily 每个会话每天一份。', ['off', 'session', 'daily'], 'session'),
  docRollAfterSections: number('session 模式下，一份文档写满多少条后新开下一份。0 表示一直追加。', 0, 100_000, 200),
  questionDoc: boolean('提问也写进在线文档，并在卡片上给直达链接。关闭后背景只写在卡片里。', true),
  docFolderToken: string('日文档的父文件夹 token。留空放「我的空间」。'),
  docSectionChars: number('写入文档的正文最大字符数。', 500, 50_000, 8_000),
}

/** Field kinds, used only by the validator below. */
const KIND = Object.fromEntries(Object.entries(FIELDS).map(([key, node]) => [key, node.type]))

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function defaultValueOf(node) {
  if (node.type === 'string') return ''
  if (node.type === 'array') return []
  return node.meta.default
}

/**
 * Fills every documented field with its default and keeps unknown keys from older
 * profiles. Explicit zeroes are preserved: several numeric fields use 0 to disable
 * a behavior, and `||` fallbacks must not turn that into the default.
 */
export function normalizeSettings(raw = {}) {
  const input = isPlainObject(raw) ? raw : {}
  const value = { ...input }
  for (const [key, node] of Object.entries(FIELDS)) {
    if (value[key] === undefined || value[key] === null) value[key] = defaultValueOf(node)
  }
  return value
}

/** Collects type and bound problems for one field; returns undefined when it is fine. */
function fieldIssue(key, node, held) {
  switch (KIND[key]) {
    case 'string':
      return typeof held === 'string' ? undefined : `${key} must be a string`
    case 'boolean':
      return typeof held === 'boolean' ? undefined : `${key} must be true or false`
    case 'number': {
      if (typeof held !== 'number' || !Number.isFinite(held)) return `${key} must be a number`
      const { min, max } = node.meta
      return held < min || held > max ? `${key} must be between ${min} and ${max}` : undefined
    }
    case 'array':
      return Array.isArray(held) && held.every(item => typeof item === 'string')
        ? undefined
        : `${key} must be an array of strings`
    case 'union':
      return node.list.some(option => option.value === held)
        ? undefined
        : `${key} must be one of: ${node.list.map(option => option.value).join(', ')}`
    default:
      return undefined
  }
}

/**
 * Validates one raw config object.
 *
 * Unknown keys are preserved: the plugin reads a few fields straight from
 * `settings`, and dropping them here would silently change behaviour.
 */
export function validateConfig(raw) {
  if (raw !== undefined && raw !== null && !isPlainObject(raw)) {
    return { issues: [{ message: 'config must be an object', path: [] }] }
  }
  const value = isPlainObject(raw) ? { ...raw } : {}

  const issues = []
  for (const [key, node] of Object.entries(FIELDS)) {
    const held = value[key]
    if (held === undefined || held === null) continue
    const message = fieldIssue(key, node, held)
    if (message !== undefined) issues.push({ message, path: [key] })
  }

  // `safeCommands` entries become regular expressions, so an invalid one must be
  // reported here rather than silently ignored at approval time.
  for (const pattern of Array.isArray(value.safeCommands) ? value.safeCommands : []) {
    if (pattern.length > 200) {
      issues.push({ message: 'safeCommands entries must be at most 200 characters', path: ['safeCommands'] })
    } else if (!isValidPattern(pattern)) {
      issues.push({ message: `safeCommands entry is not a valid regular expression: ${pattern}`, path: ['safeCommands'] })
    }
  }

  return issues.length > 0 ? { issues } : { value }
}

function isValidPattern(pattern) {
  try { new RegExp(pattern); return true } catch { return false }
}

/** The native Schemastery graph DSH projects into a form. */
const graph = {
  type: 'object',
  meta: { description: '把 DSH 的提问、审批与轮次通知推到飞书，并可在手机上操作。' },
  dict: FIELDS,
}

/**
 * Plugin `Config`: the native graph plus the Standard Schema face Cordis validates
 * with. Only the root needs `~standard`; children are graph nodes.
 */
export const Config = Object.assign(graph, {
  [Symbol.for('schemastery')]: true,
  '~standard': {
    version: 1,
    vendor: 'dsh-feishu-relay',
    validate: validateConfig,
  },
})
