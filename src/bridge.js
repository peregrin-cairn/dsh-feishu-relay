import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acceptCardAction } from './cards.js'

const READY_MARKER = '[event] ready event_key='
const MAX_STDERR_CHARS = 8192
const MAX_STDOUT_BUFFER_CHARS = 4 * 1024 * 1024

/** The human-readable message from lark-cli's JSON error envelope on stderr. */
function stderrSummary(stderr) {
  const text = String(stderr ?? '').trim()
  if (text === '') return ''
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1))
      const message = parsed?.error?.message
      if (typeof message === 'string' && message !== '') return message.slice(0, 300)
    } catch { /* fall through to the raw tail */ }
  }
  return text.split('\n').filter(line => line.trim() !== '').at(-1)?.trim().slice(0, 300) ?? ''
}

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

/** argv for sending one interactive Card 2.0 message. */
export function buildCardSendArgs({ userId, card, key }) {
  return [
    'im', '+messages-send',
    '--as', 'bot',
    '--user-id', String(userId ?? ''),
    '--msg-type', 'interactive',
    '--content', JSON.stringify(card ?? {}),
    '--idempotency-key', String(key ?? ''),
    '--json',
  ]
}

/**
 * @param whenReady - awaited before each send; the plugin resolves its identity after
 *   loading, and a send during that window would have no recipient.
 */
export function createFeishuBridge({ subprocess, config, logger, onEvent, whenReady, onChatId }) {
  const defs = [
    { key: 'im.message.receive_v1', kind: 'message' },
    ...(config.interactiveCards === true ? [{ key: 'card.action.trigger', kind: 'card' }] : []),
  ]
  const consumers = defs.map(def => ({
    ...def,
    handle: undefined,
    timer: undefined,
    ready: false,
    failures: 0,
    windowStart: Date.now(),
    generation: 0,
  }))

  const log = (level, text) => {
    if (level === 'warn') logger?.warn?.(`[dsh-feishu-relay] ${text}`)
    else logger?.info?.(`[dsh-feishu-relay] ${text}`)
  }

  function spawnConsumer(consumer) {
    const myGeneration = ++consumer.generation
    let stderr = ''
    let buffer = ''
    const child = subprocess.spawn({
      argv: [config.larkCli, 'event', 'consume', consumer.key, '--as', 'bot'],
      cwd: config.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 5000,
    })
    consumer.handle = child
    child.stderr?.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-MAX_STDERR_CHARS)
      if (!consumer.ready && stderr.includes(READY_MARKER)) {
        consumer.ready = true
        consumer.failures = 0
        log('info', `event channel ready (${consumer.key})`)
      }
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
        const accepted = consumer.kind === 'card'
          ? acceptCardAction(event, config)
          : acceptEvent(event, config)
        if (!accepted) continue
        try { onEvent?.(event) } catch (error) { log('warn', `handler failed: ${String(error)}`) }
      }
    })
    const onDone = (outcome, failure) => {
      if (myGeneration !== consumer.generation) return
      consumer.handle = undefined
      consumer.ready = false
      // The card callback consumer is optional: without a console subscription
      // lark-cli exits 2 immediately and retrying cannot fix it. Keep the text
      // channel ready and report why interactive cards are unavailable.
      if (consumer.kind === 'card' && failure === undefined && outcome?.exitCode === 2) {
        const reason = stderrSummary(stderr)
        log('warn', `event channel (${consumer.key}) unavailable (exit 2)`
          + `${reason === '' ? '' : `: ${reason}`}`
          + '; interactive card buttons disabled (subscribe card.action.trigger in Feishu console or set interactiveCards:false)')
        return
      }
      const now = Date.now()
      if (now - consumer.windowStart > 60000) { consumer.failures = 0; consumer.windowStart = now }
      consumer.failures += 1
      if (consumer.failures > 5) {
        log('warn', `event channel (${consumer.key}) died ${consumer.failures}x/minute; not restarting`)
        return
      }
      const delay = Math.min(500 * 2 ** (consumer.failures - 1), 8000)
      log('warn', failure === undefined
        ? `event channel (${consumer.key}) exited (${String(outcome?.exitCode)}); retry in ${delay}ms`
        : `event channel (${consumer.key}) failed (${String(failure)}); retry in ${delay}ms`)
      consumer.timer = setTimeout(() => {
        if (myGeneration !== consumer.generation) return
        consumer.timer = undefined
        spawnConsumer(consumer)
      }, delay)
    }
    child.done.then(
      outcome => onDone(outcome, undefined),
      error => onDone(undefined, error),
    )
  }

  function stopOne(consumer) {
    consumer.generation += 1
    if (consumer.timer !== undefined) clearTimeout(consumer.timer)
    consumer.timer = undefined
    consumer.handle?.terminate()
    consumer.handle = undefined
    consumer.ready = false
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

  // The text channel is the relay's essential channel; the card callback consumer
  // is optional and may stay unavailable when the app has not subscribed it.
  const textReady = () => consumers.some(consumer => consumer.kind === 'message' && consumer.ready)
  const cardsUsable = () => consumers.some(consumer => consumer.kind === 'card' && consumer.ready)

  return {
    get ready() { return textReady() },
    isReady() { return textReady() },
    /** Whether an interactive-card callback consumer is live right now. */
    cardsUsable() { return cardsUsable() },
    start() {
      for (const consumer of consumers) {
        if (consumer.handle !== undefined || consumer.timer !== undefined) continue
        spawnConsumer(consumer)
      }
    },
    /**
     * Re-opens the event channels, for a sign-in or app that changed under them.
     *
     * Each spawn re-reads the CLI configuration, so a consumer started before
     * `config init --new` would keep the previous app's credentials and go quiet.
     */
    restart() {
      for (const consumer of consumers) {
        stopOne(consumer)
        // A new app means the previous backoff budget says nothing about this one.
        consumer.failures = 0
        consumer.windowStart = Date.now()
      }
      for (const consumer of consumers) spawnConsumer(consumer)
    },
    stop() {
      for (const consumer of consumers) stopOne(consumer)
    },
    send(text, key) {
      return run(buildSendArgs({ userId: config.ownerOpenId, text, key }))
    },
    /** Same message rendered as a Feishu post, so links are tappable. */
    sendMarkdown(text, key) {
      return run(buildSendArgs({ userId: config.ownerOpenId, text, key, markdown: true }))
    },
    /** Sends an interactive Card 2.0 message to the owner. */
    sendCard(card, key) {
      return run(buildCardSendArgs({ userId: config.ownerOpenId, card, key }))
    },
    /**
     * Replaces a card using the delayed-update token carried by card.action.trigger.
     * The CLI reads a file for `--data` so large card JSON never hits argv limits.
     */
    async updateCard(token, card) {
      const file = join(tmpdir(), `dsh-feishu-relay-card-${randomUUID()}.json`)
      writeFileSync(file, JSON.stringify({ token, card }))
      try {
        return await run(['api', 'POST', '/open-apis/interactive/v1/card/update', '--as', 'bot', '--data', `@${file}`])
      } finally {
        try { rmSync(file, { force: true }) } catch { /* temp cleanup is best effort */ }
      }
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
