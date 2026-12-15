/**
 * Who the relay speaks to.
 *
 * The person installing this plugin should not have to look up two Feishu
 * identifiers and paste them into a form. Associating the app and signing in through
 * `@deepseek-ai/dsh-feishu` already establishes exactly one user, and
 * `lark-cli auth status --json` reports that user's open id — which is the owner this
 * plugin authorises. A chat id is not needed at all: messages are sent to the open id.
 *
 * That sign-in is the only source of authority. There is deliberately no setting that
 * names an owner: an id typed into a form could outlive the account it came from, and
 * the relay would keep treating it as authorised while the person is signed out.
 */

/** An open id as Feishu writes it. */
const OPEN_ID = /^ou_[0-9A-Za-z]+$/

/**
 * Reads the identity out of `lark-cli auth status --json`.
 *
 * Every failure returns a `reason` that names the next step, because this is the one
 * place a person sees why the relay is idle.
 *
 * @param status - the parsed command output, or anything unparseable.
 * @returns `{ openId, userName }` when the relay may act, else `{ reason }`.
 */
export function parseAuthStatus(status) {
  if (status === null || typeof status !== 'object') {
    return { reason: '无法读取飞书登录状态：lark-cli auth status 没有返回 JSON' }
  }
  const identities = status.identities
  if (identities === null || typeof identities !== 'object') {
    return { reason: '无法读取飞书登录状态：输出里没有 identities' }
  }

  const bot = identities.bot ?? {}
  // An unconfigured app is the first thing to fix, so it is reported before the bot.
  if (bot.status === 'unconfigured' || status.identity === undefined && bot.status === undefined) {
    return { reason: '还没有关联飞书应用：请在插件页用 @deepseek-ai/dsh-feishu 关联应用' }
  }
  // Without the bot identity nothing can be sent, however signed in the person is.
  if (bot.status !== 'ready') {
    return { reason: `机器人身份不可用（${String(bot.status ?? 'unknown')}）：请在插件页用 @deepseek-ai/dsh-feishu 重新登录` }
  }

  const user = identities.user ?? {}
  const openId = user.openId
  if (typeof openId !== 'string' || openId === '') {
    return { reason: `还没有登录飞书（${String(user.status ?? 'unknown')}）：请在插件页用 @deepseek-ai/dsh-feishu 登录` }
  }
  if (!OPEN_ID.test(openId)) {
    return { reason: `登录状态里的 open_id 不合法：${openId.slice(0, 12)}…` }
  }
  const userName = typeof user.userName === 'string' && user.userName !== '' ? user.userName : undefined
  const appId = typeof status.appId === 'string' && status.appId !== '' ? status.appId : undefined
  return { openId, ...userName === undefined ? {} : { userName }, ...appId === undefined ? {} : { appId } }
}

/**
 * What changed between two readings of the sign-in state.
 *
 * The relay resolves the owner once at startup, so a person who signs in as someone
 * else, or an app that is re-linked, would otherwise leave it acting for an identity
 * nobody uses: it would drop every message from the new user and keep sending to the
 * old one. This turns each reading into the action to take.
 *
 * @param previous - the identity in force, or undefined while signed out.
 * @param next - the latest reading: an identity, or `{ reason }` when unusable.
 * @returns undefined when nothing needs doing, else the change to apply.
 */
export function evaluateIdentity({ previous, next }) {
  if (next.openId === undefined) {
    // Staying signed out is the same state; only the transition deserves a log line.
    return previous === undefined ? undefined : { kind: 'signed-out', reason: next.reason, from: previous }
  }
  if (previous === undefined) return { kind: 'account', owner: next, from: undefined }
  const account = previous.openId !== next.openId
  const app = previous.appId !== next.appId
  if (!account && !app) return undefined
  const kind = account && app ? 'app-and-account' : app ? 'app' : 'account'
  return { kind, owner: next, from: previous }
}

/**
 * How the authorised person appears in the log: a name when the CLI reports one.
 *
 * The open id is shortened: the log is read by a person, and the full value is only
 * useful for comparing against the Feishu console.
 */
export function describeIdentity({ openId, userName }) {
  const short = `${String(openId).slice(0, 7)}…`
  return typeof userName === 'string' && userName !== '' ? `${userName} (${short})` : short
}

/**
 * A promise that outbound messages wait on.
 *
 * The plugin loads before the CLI answers, so a turn that ends in that window would
 * otherwise try to send to an empty recipient. Rejecting rather than hanging keeps a
 * failed sign-in from turning into a silent queue.
 */
export function createIdentityGate() {
  let owner
  let failure
  const waiters = []
  const flush = () => {
    while (waiters.length > 0) {
      const waiter = waiters.shift()
      if (owner !== undefined) waiter.resolve(owner)
      else waiter.reject(new Error(failure ?? 'identity unavailable'))
    }
  }
  return {
    wait() {
      if (owner !== undefined) return Promise.resolve(owner)
      if (failure !== undefined) return Promise.reject(new Error(failure))
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
    },
    setOwner(next) {
      owner = next
      failure = undefined
      flush()
    },
    setUnavailable(reason) {
      owner = undefined
      failure = String(reason ?? 'identity unavailable')
      flush()
    },
    get owner() { return owner },
  }
}

/**
 * Follows the sign-in while the relay runs.
 *
 * Kept out of the plugin body so the reaction to each reading is testable without a
 * Host: `tick()` performs one check and returns the change it applied.
 *
 * @param readOwner - resolves the current identity, or `{ reason }`.
 * @param onChange - called with the new identity after a user or app change.
 * @param onLost - called when the sign-in is gone.
 * @param intervalMs - how often to look; the plugin reads its own setting.
 * @param timers - `{ set, clear }`, so a test drives `tick()` itself.
 */
export function createSignInWatcher({
  readOwner,
  onChange,
  onLost,
  onError,
  intervalMs = 60_000,
  timers = { set: (fn, ms) => setInterval(fn, ms), clear: (handle) => clearInterval(handle) },
} = {}) {
  let current
  let handle

  /**
   * One check. A reading identical to the last one does nothing, so the log stays
   * quiet and the consumer is not restarted without a reason.
   *
   * @returns the applied change, or undefined.
   */
  async function tick() {
    let next
    try {
      next = await readOwner()
    } catch (error) {
      next = { reason: String(error) }
    }
    const change = evaluateIdentity({ previous: current, next })
    if (change === undefined) return undefined
    if (change.kind === 'signed-out') {
      const previous = current
      current = undefined
      try {
        onLost?.(change)
      } catch (error) {
        current = previous
        onError?.(error)
        return { kind: 'error', error }
      }
      return change
    }
    const previous = current
    current = change.owner
    try {
      onChange?.(change)
    } catch (error) {
      current = previous
      onError?.(error)
      return { kind: 'error', error }
    }
    return change
  }

  return {
    /** The identity in force, or undefined before the first reading. */
    get current() { return current },
    /** Adopt the identity the plugin resolved at startup. */
    seed(owner) { current = owner },
    /** Run one check now. */
    tick,
    start() {
      if (handle !== undefined) return
      handle = timers.set(() => { void tick().catch(() => {}) }, Math.max(10_000, Number(intervalMs) || 60_000))
      // The timer must not keep the process alive.
      if (typeof handle?.unref === 'function') handle.unref()
    },
    stop() {
      if (handle === undefined) return
      timers.clear(handle)
      handle = undefined
    },
  }
}

/**
 * The owner to act as: the user currently signed in through the Feishu plugin.
 *
 * @param runCli - runs one lark-cli command and returns its parsed JSON.
 * @returns `{ openId, userName }` or `{ reason }`.
 */
export async function resolveOwner({ runCli }) {
  let status
  try {
    status = await runCli(['auth', 'status', '--json'])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { reason: `读取飞书登录状态失败：${message.slice(0, 200)}` }
  }
  return parseAuthStatus(status)
}
