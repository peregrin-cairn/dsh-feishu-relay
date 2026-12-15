const READY_MARKER = '[event] ready event_key='
const MAX_STDERR_CHARS = 8192
const MAX_STDOUT_BUFFER_CHARS = 4 * 1024 * 1024

export function parseEventLine(line) {
  const text = String(line ?? '').trim()
  if (!text.startsWith('{')) return null
  try { return JSON.parse(text) } catch { return null }
}

/**
 * Whether one inbound event is an instruction from the owner.
 *
 * The relay deliberately answers only the owner's **private** conversation with the
 * bot: in a group chat every member can read the cards and type into the reply box,
 * and the person who may drive this machine is exactly one.
 *
 * @param event - one NDJSON record from `lark-cli event consume`.
 * @param config - reads `ownerOpenId`; an empty owner accepts nothing.
 */
export function acceptEvent(event, { ownerOpenId } = {}) {
  if (event === null || typeof event !== 'object') return false
  const owner = String(ownerOpenId ?? '')
  // Without an owner there is nobody to authorise, so nothing is accepted: falling
  // back to "any sender" would hand control of the machine to whoever writes first.
  if (owner === '') return false
  if (event.chat_type !== 'p2p') return false
  if (event.sender_type !== 'user') return false
  if (event.sender_id !== owner) return false
  if (typeof event.content !== 'string' || event.content.trim() === '') return false
  return true
}

/**
 * argv for one outbound message.
 *
 * `--markdown` wraps the body as a Feishu post, which is what makes a URL inside
 * it tappable; plain `--text` leaves the URL as dead characters on a phone.
 * `--json` is required because callers parse the reply.
 */
export function buildSendArgs({ userId, text, key, markdown = false }) {
  return [
    'im', '+messages-send',
    '--as', 'bot',
    // The recipient is the person, not a conversation: `+messages-send` resolves the
    // private chat from the open id, so nobody has to look a chat id up.
    '--user-id', String(userId ?? ''),
    markdown ? '--markdown' : '--text', String(text ?? ''),
    '--idempotency-key', String(key ?? ''),
    '--json',
  ]
}

/**
 * @param whenReady - awaited before each send; the plugin resolves its identity after
 *   loading, and a send during that window would have no recipient.
 */
export function createFeishuBridge({ subprocess, config, logger, onEvent, whenReady, onChatId }) {
  const argv = [config.larkCli, 'event', 'consume', 'im.message.receive_v1', '--as', 'bot']
  let handle
  let stopping = false
  let ready = false
  let failures = 0
  let windowStart = Date.now()
  let timer
  let generation = 0

  const log = (level, text) => {
    if (level === 'warn') logger?.warn?.(`[dsh-feishu-relay] ${text}`)
    else logger?.info?.(`[dsh-feishu-relay] ${text}`)
  }

  function spawnConsumer() {
    const myGeneration = ++generation
    let stderr = ''
    let buffer = ''
    const child = subprocess.spawn({
      argv,
      cwd: config.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 5000,
    })
    handle = child
    child.stderr?.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-MAX_STDERR_CHARS)
      if (!ready && stderr.includes(READY_MARKER)) { ready = true; failures = 0; log('info', 'event channel ready') }
    })
    child.stdout?.on('data', (chunk) => {
      buffer += chunk.toString()
      if (buffer.length > MAX_STDOUT_BUFFER_CHARS) {
        log('warn', 'event channel produced an oversized line; dropping its oldest part')
        buffer = buffer.slice(-MAX_STDOUT_BUFFER_CHARS)
      }
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const event = parseEventLine(line)
        if (event === null) continue
        if (!acceptEvent(event, config)) continue
        try { onEvent?.(event) } catch (error) { log('warn', `handler failed: ${String(error)}`) }
      }
    })
    child.done.then((outcome) => {
      if (myGeneration !== generation) return
      handle = undefined
      ready = false
      if (stopping) return
      const now = Date.now()
      if (myGeneration !== generation) return
      if (now - windowStart > 60000) { failures = 0; windowStart = now }
      failures += 1
      if (failures > 5) { log('warn', `event channel died ${failures}x/minute; not restarting`); return }
      const delay = Math.min(500 * 2 ** (failures - 1), 8000)
      log('warn', `event channel exited (${String(outcome.exitCode)}); retry in ${delay}ms`)
      timer = setTimeout(() => {
        if (myGeneration !== generation) return
        timer = undefined
        spawnConsumer()
      }, delay)
    })
  }

  /** Runs one command with no identity gate; used to read the identity itself. */
  async function runUngated(args) {
    const child = subprocess.spawn({
      argv: [config.larkCli, ...args],
      cwd: config.cwd,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 10000,
    })
    let out = ''
    let err = ''
    child.stdout?.on('data', (chunk) => { out += chunk.toString() })
    child.stderr?.on('data', (chunk) => { err += chunk.toString() })
    const outcome = await child.done
    if (outcome.exitCode !== 0) {
      throw new Error(`lark-cli ${args[0]} ${args[1]} failed (${String(outcome.exitCode)}): ${err.slice(0, 300)}`)
    }
    return JSON.parse(out)
  }

  async function run(args) {
    if (whenReady !== undefined) await whenReady()
    const result = await runUngated(args)
    // The first send to an open id creates the private conversation; its id is what
    // the audit scripts need to read the same thread back.
    const chatId = result?.data?.chat_id
    if (typeof chatId === 'string' && chatId !== '') {
      try { onChatId?.(chatId) } catch { /* recording is best effort */ }
    }
    return result
  }

  return {
    get ready() { return ready },
    isReady() { return ready },
    start() {
      if (handle !== undefined || timer !== undefined) return
      stopping = false
      spawnConsumer()
    },
    /**
     * Re-opens the event channel, for a sign-in or app that changed under it.
     *
     * Each spawn re-reads the CLI configuration, so a consumer started before
     * `config init --new` would keep the previous app's credentials and go quiet.
     */
    restart() {
      stopping = true
      generation += 1
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      handle?.terminate()
      handle = undefined
      // A new app means the previous backoff budget says nothing about this one.
      stopping = false
      failures = 0
      windowStart = Date.now()
      ready = false
      spawnConsumer()
    },
    stop() {
      stopping = true
      generation += 1
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      handle?.terminate()
      handle = undefined
      ready = false
    },
    send(text, key) {
      return run(buildSendArgs({ userId: config.ownerOpenId, text, key }))
    },
    /** Same message rendered as a Feishu post, so links are tappable. */
    sendMarkdown(text, key) {
      return run(buildSendArgs({ userId: config.ownerOpenId, text, key, markdown: true }))
    },
    reply(messageId, text, key) {
      return run(['im', '+messages-reply', '--as', 'bot', '--message-id', messageId, '--text', text, '--idempotency-key', key, '--json'])
    },
    /** Sends a file the Feishu CLI can reach: a path relative to its own cwd. */
    sendFile(relativePath, key) {
      return run(['im', '+messages-send', '--as', 'bot', '--user-id', config.ownerOpenId, '--file', relativePath, '--idempotency-key', key, '--json'])
    },
    /**
     * Runs any lark-cli subcommand with the plugin's identity and cwd, without the
     * send gate — reading the sign-in state is what establishes the gate.
     */
    runCli(args) {
      return runUngated(Array.isArray(args) ? args : [])
    },
  }
}
