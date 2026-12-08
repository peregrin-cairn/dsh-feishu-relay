import { homedir } from 'node:os'
import { join } from 'node:path'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { createFeishuBridge } from './bridge.js'
import { createStateStore } from './state.js'
import { createQuestionResponder } from './questions.js'
import { createApprovalResponder } from './approvals.js'
import { createNotifier } from './notifier.js'
import { createInbound } from './commands.js'
import { relayKey } from './keys.js'
import { createNoticeCenter, registerNoticeRoute } from './notice-center.js'
import { createSessionLookup } from './sessions.js'
import { withContent } from './content.js'
import { findWorkspaceFiles } from './attachments.js'
import { resolveLarkCli } from './lark-cli.js'
import { renderWatchNotice } from './watch-notice.js'
import { createIdentityGate, createSignInWatcher, describeIdentity, resolveOwner } from './identity.js'
import { PREFIX, dropNarration, renderFailure, renderTurnEnd, sessionLabel, tailClamp } from './format.js'
import { SUMMARY_SYSTEM_PROMPT, buildSummaryPrompt, summarizeTurn } from './summarize.js'
import {
  buildSearchArgs,
  dailyDocTitle,
  localClock,
  localStamp,
  sessionDocTitle,
  shouldRoll,
  localDate,
  pickDocByTitle,
  publishTurnSection,
  questionSection,
  sectionMarkdown,
} from './docs.js'
import { Config } from './config.js'

/** Where `@deepseek-ai/dsh-feishu` may have installed lark-cli, most specific first. */
function cliAnchors(ctx) {
  const profile = (() => {
    try { return ctx.get('profileContext') } catch { return undefined }
  })()
  if (profile === undefined) return []
  const anchors = []
  if (typeof profile.installAnchor === 'string') anchors.push(profile.installAnchor)
  if (typeof profile.dir === 'string') anchors.push(join(profile.dir, 'package.json'))
  return anchors
}

export const name = 'dsh-feishu-relay'
export const inject = ['subprocess', 'sessionController']
export { Config }

export function apply(ctx, config = {}) {
  const settings = { ...config }
  // `larkCli` is optional: follow the layout @deepseek-ai/dsh-feishu produces so a
  // profile that bundles it needs no path configuration.
  const resolved = resolveLarkCli({ configured: settings.larkCli, anchors: cliAnchors(ctx) })
  if (resolved.path === undefined) {
    ctx.logger?.warn?.(`[dsh-feishu-relay] lark-cli not found (${resolved.reason}); ` +
      'install @deepseek-ai/dsh-feishu, or set larkCli to its absolute path; plugin stays idle')
    return
  }
  settings.larkCli = resolved.path

  const stateDir = settings.stateDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-feishu-relay')
  const state = createStateStore({
    dir: stateDir,
    retentionMs: Number(settings.requestRetentionMs) || 7 * 24 * 60 * 60 * 1000,
  })
  const logger = createFileLogger(ctx.logger, stateDir)
  logger.info(`lark-cli resolved (${resolved.source}) -> ${resolved.path}`)
  const notices = createNoticeCenter({ limit: settings.webNoticeLimit ?? 50 })
  /** Session ids whose turn is running; drives `/relay progress` and `/relay stop`. */
  const runningSessions = new Set()
  const waits = new Map()
  const abort = () => new AbortController().signal
  const sessionsApi = () => ctx.sessionController

  const hasLiveClient = () => {
    try { return ctx.get('typertGateway')?.hasLiveClient?.() === true } catch { return false }
  }

  const sessionLookup = createSessionLookup({ sessionController: sessionsApi(), signal: abort })
  const listSessions = sessionLookup.list
  const describeSession = sessionLookup.describe
  /** When each session's current turn started, for the `12m34s` line. */
  const turnStart = new Map()
  /** One document per session per day; `date` guards the rollover. */
  const docCache = new Map()

  // `shouldHandle` runs inside a synchronous waterfall listener, so session
  // origins come from a cache refreshed in the background.
  const sessionOrigin = new Map()
  async function refreshSessionOrigins() {
    try {
      const items = await listSessions()
      sessionOrigin.clear()
      for (const item of items) sessionOrigin.set(String(item.sessionId), item.origin)
    } catch { /* list unavailable; keep the previous snapshot */ }
  }

  const shouldHandle = (sessionId) => {
    try { if (state.isWatched(String(sessionId))) return true } catch { /* state not loaded yet */ }
    // Subagent sessions never get their own Feishu card: their parent reports the
    // turn anyway, and a timeout there would silently kill a child task.
    if (sessionOrigin.get(String(sessionId)) === 'subagent') return false
    // Unwatched sessions only bridge while nobody is watching the web page; set
    // `bridgeUnwatched: false` to keep them purely native.
    if (settings.bridgeUnwatched === false) return false
    return !hasLiveClient()
  }

  // The native card never won a question (0 of 12 measured), but a person working
  // in the browser answers approvals in seconds, so an immediate push duplicates
  // every one of them. The default here stays 0 for questions' sake; the shipped
  // profile sets a grace window so an attended approval is answered once.
  const fallbackDelayMs = settings.fallbackDelayMs === undefined
    ? 0
    : Math.max(0, Number(settings.fallbackDelayMs) || 0)
  const nativeHardCapMs = Math.max(fallbackDelayMs, Number(settings.nativeTimeoutMs) || 1800000)

  /**
   * Hands one request to DSH's own answerer. It is only called when a web client
   * is actually connected: without one the forwarded request parks inside the
   * gateway and is replayed on the next connection, resurrecting a card that can
   * no longer be answered.
   *
   * The rejection arm is mandatory — an unhandled rejection from a lost race is
   * fatal to the DSH process.
   */
  function beginNative(next) {
    if (hasLiveClient() !== true) return undefined
    return Promise.resolve()
      .then(() => next())
      .then(
        value => ({ kind: 'native', value }),
        () => ({ kind: 'gone' }),
      )
  }

  /** Waits at most `fallbackDelayMs` for the native branch before bridging. */
  async function firstOfNative(native) {
    if (native === undefined) return { kind: 'timeout' }
    return Promise.race([
      native,
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ kind: 'timeout' }), fallbackDelayMs)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
  }

  let inbound
  const workdir = settings.cwd ?? process.cwd()
  // The owner is resolved after the CLI is reachable, and sends wait on it: a turn
  // that ends in that window would otherwise go out with no recipient.
  const identity = createIdentityGate()
  const bridgeConfig = { ...settings, cwd: workdir }
  const bridge = withContent(createFeishuBridge({
    subprocess: ctx.subprocess,
    config: bridgeConfig,
    logger,
    whenReady: () => identity.promise,
    // Remember the conversation the bot actually uses, so the audit scripts can read
    // the same thread without anyone configuring its id.
    onChatId: (chatId) => { void state.setChatId(chatId).catch(() => {}) },
    onEvent: (event) => {
      if (settleWaiter(event)) return
      void inbound?.(event, undefined)
    },
  }), {
    cwd: workdir,
    logger,
    attach: settings.attachFiles !== false,
    maxFiles: Number(settings.attachMaxFiles) || 3,
    maxFileBytes: Number(settings.attachMaxFileBytes) || 2 * 1024 * 1024,
    excerptChars: Number(settings.attachExcerptChars) || 1500,
  })

  function settleWaiter(event) {
    const quoted = event.reply_to ?? event.root_id
    // Carry the person's own message id so the answer receipt can reply to it.
    const answer = { text: event.content, messageId: String(event.message_id ?? '') || undefined }
    for (const [requestId, waiter] of waits) {
      if (typeof quoted === 'string' && waiter.messageIds.includes(quoted)) {
        // A multi-question request keeps every card in its id list. Quoting an
        // earlier card must not answer the question that is waiting now.
        if (waiter.currentMessageId !== undefined && quoted !== waiter.currentMessageId) {
          void bridge.reply(
            quoted,
            '这是前面那道题的卡片，请引用最新那条提问来回答。',
            relayKey('qw', `${requestId}:${quoted}`),
          )
          return true
        }
        waits.delete(requestId)
        waiter.resolve(answer)
        return true
      }
    }
    // The unquoted fallback exists for people who type a bare answer without
    // quoting anything. It must not steal a message that quotes a *different*
    // card: that answer belongs to another request.
    if (typeof quoted !== 'string' && waits.size === 1) {
      const [requestId, waiter] = [...waits][0]
      if (waiter.allowUnquoted) {
        waits.delete(requestId)
        waiter.resolve(answer)
        return true
      }
    }
    return false
  }

  const questionResponder = createQuestionResponder({
    bridge, state, config: settings, shouldHandle, logger, describeSession, notices,
    beginNative, firstOfNative, nativeHardCapMs,
    /**
     * The assistant text that led to this question. A question alone is not
     * answerable on a phone — `session-code-review`'s phase-2 confirmation asks
     * about a summary the person cannot see there.
     */
    contextTail: async (sessionId) => {
      const limit = Number(settings.backgroundChars) === 0
        ? 0
        : Number(settings.backgroundChars) || 1200
      if (limit <= 0) return undefined
      const segments = await readBackground(sessionId)
      if (segments.length === 0) return undefined
      // The assistant text is what the question is usually built on, so it keeps
      // the largest share; the tool result and the user's own line follow.
      const shares = [0.6, 0.25, 0.15]
      return segments.map((segment, index) => {
        // Drop the narration first: what is left is what the question is about.
        const clean = dropNarration(segment.text)
        if (clean === '') return undefined
        const cap = Math.max(120, Math.floor(limit * (shares[index] ?? 0.15)))
        // Keep the tail: the reason for a question is written right before it, while
        // the opening of the turn is usually still the reader's own request restated.
        // Cut at a sentence boundary, because a character cut starts mid-word and
        // leaves a code span's backtick dangling.
        const text = clean.length > cap ? `…${tailClamp(clean, cap - 1)}` : clean
        return `［${segment.source}］${text}`
      }).filter((segment) => segment !== undefined).join('\n\n')
    },
    waitForAnswer: ({ requestId, feishuMessageIds, currentMessageId, signal }) => new Promise((resolve) => {
      const waiter = { messageIds: [...feishuMessageIds], currentMessageId, allowUnquoted: true, resolve }
      waits.set(requestId, waiter)
      signal?.addEventListener('abort', () => {
        if (waits.get(requestId) === waiter) { waits.delete(requestId); resolve(undefined) }
      }, { once: true })
    }),
  })

  const lookupArgs = async (callId, sessionId, toolName) => {
    try {
      const page = await sessionsApi().events({
        address: { kind: 'session', sessionId },
        maxMessages: 120,
      }, abort())
      const events = (page.records ?? []).map(record => record.event).filter(event => event !== undefined)
      const results = new Set(events
        .filter(event => event.type === 'tool/result')
        .map(event => String(event.data?.callId)))
      if (callId !== undefined) {
        const hit = events.find(event =>
          event.type === 'tool/call' && String(event.data?.callId) === String(callId))
        if (typeof hit?.data?.arguments === 'string') return hit.data.arguments
      }
      const pending = events.filter(event =>
        event.type === 'tool/call'
        && !results.has(String(event.data?.callId))
        && (toolName === undefined || event.data?.name === toolName))
      // Only an unambiguous candidate may stand in for a missing callId: with two
      // parallel calls the newest one is not necessarily the one being approved,
      // and rendering its arguments would describe a command the card cannot know.
      if (pending.length !== 1) return undefined
      const only = pending[0]
      return typeof only?.data?.arguments === 'string' ? only.data.arguments : undefined
    } catch (error) {
      logger.warn(`approval argument lookup failed: ${String(error)}`)
      return undefined
    }
  }

  const approvalResponder = createApprovalResponder({
    bridge, state, config: settings, shouldHandle, lookupArgs, logger, describeSession, notices,
    beginNative, firstOfNative, nativeHardCapMs,
    waitForApproval: ({ requestId, messageId, signal }) => new Promise((resolve) => {
      let idleTimer
      let capTimer
      let watch
      const finish = (value) => {
        if (idleTimer !== undefined) clearTimeout(idleTimer)
        if (capTimer !== undefined) clearTimeout(capTimer)
        if (watch !== undefined) clearInterval(watch)
        if (waits.get(requestId) === waiter) waits.delete(requestId)
        resolve(value)
      }
      const waiter = {
        messageIds: messageId === undefined ? [] : [messageId],
        allowUnquoted: false,
        resolve: (answer) => {
          const text = answer !== null && typeof answer === 'object' ? answer.text : answer
          const value = String(text ?? '').trim()
          const decision = value === '1' ? 'approve' : value === '2' ? 'reject' : undefined
          const answerMessageId = answer !== null && typeof answer === 'object' ? answer.messageId : undefined
          finish(decision === undefined ? undefined : { decision, messageId: answerMessageId })
        },
      }
      waits.set(requestId, waiter)
      const approvalTimeout = Number(settings.approvalTimeoutMs) || 600000
      // While a web client is connected the approval card is still answerable, so
      // the clock must not run; it starts once nobody is at a computer.
      let expired = false
      const armIdle = () => {
        if (expired || idleTimer !== undefined || hasLiveClient() === true) return
        idleTimer = setTimeout(() => {
          idleTimer = undefined
          if (settings.approvalTimeoutAction === 'wait') {
            // Keep the request open: a person who was away can still answer, and
            // only the hard cap ends it.
            expired = true
            logger?.info?.(`approval ${requestId} reached its timeout but stays open (approvalTimeoutAction=wait)`)
            return
          }
          finish(undefined)
        }, approvalTimeout)
        if (typeof idleTimer.unref === 'function') idleTimer.unref()
      }
      watch = setInterval(armIdle, 15000)
      if (typeof watch.unref === 'function') watch.unref()
      // A stuck "online" client must not hold a turn forever.
      capTimer = setTimeout(() => finish(undefined), nativeHardCapMs)
      if (typeof capTimer.unref === 'function') capTimer.unref()
      armIdle()
      signal?.addEventListener('abort', () => finish(undefined), { once: true })
    }),
  })

  const labelOf = async (sessionId) => {
    const id = String(sessionId)
    const title = await sessionLookup.titleOf(id).catch(() => undefined)
    return sessionLabel({ title, sessionId: id })
  }

  /**
   * One turn's text plus the counters the status line shows.
   *
   * Reads the same event page the old raw-tail path used, so the switch to a
   * summary changed what is *sent*, not where it comes from.
   */
  async function readTurn(sessionId) {
    try {
      const page = await sessionsApi().events({ address: { kind: 'session', sessionId }, maxMessages: 40 }, abort())
      const events = (page.records ?? []).map(record => record.event).filter(event => event !== undefined)
      const lastUser = events.findLastIndex(event => event.type === 'user/message')
      const turn = events.slice(lastUser + 1)
      const textOf = (content) => (content ?? [])
        .filter(block => block?.type === 'text')
        .map(block => block.text)
        .join('\n')
        .trim()
      const body = turn
        .filter(event => event.type === 'assistant/message')
        .map(event => textOf(event.data?.message?.content))
        .filter(part => part !== '')
        .join('\n\n')
        .trim()
      const tools = turn.filter(event => event.type === 'tool/call').length
      const argsText = turn
        .filter(event => event.type === 'tool/call')
        .map(event => String(event.data?.arguments ?? ''))
        .join('\n')
      let files = 0
      try {
        files = findWorkspaceFiles(argsText, workdir, { maxFiles: 999, maxFileBytes: 0 }).length
      } catch { files = 0 }
      return { body, tools, files }
    } catch {
      return { body: '', tools: 0, files: 0 }
    }
  }

  /**
   * Optional LLM upgrade. Any missing service, abort or malformed answer returns
   * undefined so `summarizeTurn` keeps the deterministic points.
   */
  async function summarizeWithLlm(text, options = {}) {
    const llm = (() => { try { return ctx.get('llm') } catch { return undefined } })()
    const selection = (() => { try { return ctx.get('agentDefaultModel')?.currentSelection?.() } catch { return undefined } })()
    if (llm === undefined || selection?.provider === undefined || selection?.model === undefined) return undefined
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(500, Number(settings.summaryLlmTimeoutMs) || 8000))
    if (typeof timer.unref === 'function') timer.unref()
    try {
      const stream = llm.stream({
        provider: selection.provider,
        model: selection.model,
        system: SUMMARY_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: [{ type: 'text', text: buildSummaryPrompt(text, { maxPoints: options.maxPoints }) }] }],
        maxTokens: 600,
        signal: controller.signal,
      })
      let out = ''
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta') out += chunk.text
        if (chunk?.type === 'finish') break
      }
      const start = out.indexOf('{')
      const end = out.lastIndexOf('}')
      if (start < 0 || end <= start) return undefined
      return JSON.parse(out.slice(start, end + 1))
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Appends one section to the session's document and returns its link, or undefined.
   *
   * `session` keeps one document per conversation and starts a new one after
   * `docRollAfterSections`; `daily` keeps the earlier per-day behaviour.
   *
   * @param build - receives the section stamp and returns that section's markdown.
   */
  async function appendDocSection(sessionId, label, build) {
    const mode = settings.docMode ?? 'session'
    if (mode === 'off') return undefined
    const id = String(sessionId)
    const date = localDate()
    const perDay = mode === 'daily'
    const shortId = id.slice(-8)
    const record = await Promise.resolve(state.getDoc(perDay ? `${id}:${date}` : id)).catch(() => undefined)
    const budget = Number(settings.docRollAfterSections) || 0
    // A document that has taken its budget starts the next part on the next turn.
    const roll = perDay ? false : shouldRoll(record?.sections ?? 0, budget)
    const part = roll ? (Number(record?.part) || 1) + 1 : Number(record?.part) || 1
    const title = perDay
      ? dailyDocTitle({ sessionTitle: label, date })
      : sessionDocTitle({ sessionTitle: label, shortId, part })
    const docKey = perDay ? `${id}:${date}` : id
    // The title lookup is authoritative, not the record: a reload, a wiped state
    // file or an earlier bug can leave duplicates, and only the oldest document
    // with this exact title is the one this work should live in.
    const found = await findDailyDoc(title)
    const reusable = perDay ? record?.date === date : record !== undefined && !roll
    const cached = found ?? (reusable ? record : undefined) ?? (perDay ? docCache.get(id) : undefined)
    // Local date and clock: a session document outlives a day, so `15:30:42` alone
    // no longer locates a section.
    const section = build(perDay ? localClock() : localStamp())
    const reuse = cached !== undefined
    const published = await publishTurnSection({
      runCli: (args) => bridge.runCli(args),
      docToken: reuse ? cached.token : undefined,
      docUrl: reuse ? cached.url : undefined,
      title,
      section,
      folderToken: settings.docFolderToken,
      onError: (reason) => logger.warn(`document failed for ${id}: ${reason}`),
    })
    if (published === undefined) {
      logger.warn(`document unavailable for ${id}; notification goes out without a link`)
      return undefined
    }
    // `sections` is what the roll decision reads; a fresh document starts at one.
    const sections = (reuse ? Number(record?.sections ?? 0) : 0) + 1
    const saved = { date, part, sections, token: published.token, url: published.url }
    if (perDay) docCache.set(id, saved)
    await Promise.resolve(state.setDoc(docKey, saved))
      .catch((error) => logger.warn(`document record failed for ${id}: ${String(error)}`))
    return published
  }

  /** Writes the turn's section: conclusion, points, decision and full body. */
  async function ensureSessionDoc(sessionId, label, summary, body, metrics = {}) {
    return appendDocSection(sessionId, label, (at) => sectionMarkdown({
      at,
      durationMs: metrics.durationMs,
      tools: metrics.tools,
      files: metrics.files,
      points: summary.points,
      todo: summary.todo,
      body,
      maxChars: Number(settings.docSectionChars) || 8000,
    }))
  }

  /**
   * Writes the question's own section, so the card can stay a card.
   *
   * The card is capped at eight lines; the reasoning behind a question usually is not.
   * Opting out returns undefined, and the card then carries the longer background.
   */
  async function ensureQuestionDoc(sessionId, label, question, context) {
    if (settings.questionDoc === false) return undefined
    return appendDocSection(sessionId, label, (at) => questionSection({ at, question, context }))
  }

  /** Looks up today's document by title; undefined when the search fails. */
  async function findDailyDoc(title) {
    try {
      const response = await bridge.runCli(buildSearchArgs({ title }))
      const found = pickDocByTitle(response?.data?.results, title)
      if (found === undefined) return undefined
      return { date: localDate(), token: found.token, url: found.url }
    } catch (error) {
      logger.warn(`daily document lookup failed: ${String(error)}`)
      return undefined
    }
  }

  /**
   * Builds the turn-end (or failure) card: summary points, status counters and
   * the full-body link. Never throws — the notifier falls back to a bare header.
   */
  async function composeTurnText(sessionId, error) {
    const id = String(sessionId)
    const label = await labelOf(id)
    const turn = await readTurn(id)
    const mode = settings.summaryMode ?? 'auto'
    const summary = mode === 'off'
      ? { points: [], todo: undefined, mode: 'none' }
      : await summarizeTurn({
        text: turn.body,
        llm: mode === 'auto' ? summarizeWithLlm : undefined,
        timeoutMs: Number(settings.summaryLlmTimeoutMs) || 8000,
        minCharsForLlm: Number(settings.summaryMinCharsForLlm) || 0,
        maxPoints: Number(settings.summaryMaxPoints) || 3,
        pointChars: Number(settings.summaryPointChars) || 60,
      })
    // The document's 要点 quality is the whole reason the LLM path exists, so record
    // which producer actually ran — a silent fallback looks like a good summary.
    logger.info(`summary mode=${summary.mode} points=${summary.points.length} for ${id}`)
    const startedAt = turnStart.get(id)
    const durationMs = startedAt === undefined ? 0 : Math.max(0, Date.now() - startedAt)
    const doc = await ensureSessionDoc(id, label, summary, turn.body, {
      durationMs,
      tools: turn.tools,
      files: turn.files,
    }).catch(() => undefined)
    turnStart.delete(id)
    // Prefer the deep link: Feishu restores a document to the reader's last
    // position, so a bare URL can open anywhere in a page that grows all day.
    const docUrl = doc?.anchorUrl ?? doc?.url
    if (error !== undefined) return renderFailure({ label, reason: String(error), todo: summary.todo, docUrl })
    return renderTurnEnd({
      label,
      durationMs,
      headline: summary.headline,
      points: summary.points,
      todo: summary.todo,
      docUrl,
    })
  }

  const notifier = createNotifier({
    bridge, state, config: settings, logger, notices,
    listSessions,
    compose: composeTurnText,
    deliverables: async (sessionId, key) => {
      if (settings.attachFiles === false) return
      const page = await sessionsApi().events({ address: { kind: 'session', sessionId }, maxMessages: 40 }, abort())
      const events = (page.records ?? []).map(record => record.event).filter(event => event !== undefined)
      const lastUser = events.findLastIndex(event => event.type === 'user/message')
      const argsText = events
        .slice(lastUser + 1)
        .filter(event => event.type === 'tool/call')
        .map(event => String(event.data?.arguments ?? ''))
        .join('\n')
      if (argsText === '') return
      const limit = Math.max(1, Math.min(3, Number(settings.attachMaxFiles) || 3))
      const files = findWorkspaceFiles(argsText, workdir, {
        maxFiles: limit,
        maxFileBytes: Number(settings.attachMaxFileBytes) || 2 * 1024 * 1024,
      }).filter(file => file.attached)
      for (const file of files) {
        try {
          await bridge.sendFile(file.relative, relayKey('dl', `${key}:${file.relative}`))
          logger?.info?.(`deliverable sent: ${file.relative}`)
        } catch (error) {
          logger?.warn?.(`deliverable ${file.relative} failed: ${String(error)}`)
        }
      }
    },
    isWatched: (sessionId) => state.isWatched(String(sessionId)),
  })


  /**
   * The text a question is built on, whatever produced it.
   *
   * Skills and plugins differ in where they put the baseline: usually the
   * assistant message that announces the question, sometimes a tool result (a
   * skill script printing its findings), occasionally only the user's own
   * message. A question card that carries none of them is unanswerable on a
   * phone, so fall through all three.
   */
  async function readBackground(sessionId) {
    const textOf = (content) => (content ?? [])
      .filter(block => block?.type === 'text')
      .map(block => block.text)
      .join('\n')
      .trim()
    try {
      const page = await sessionsApi().events({ address: { kind: 'session', sessionId }, maxMessages: 30 }, abort())
      const events = (page.records ?? []).map(record => record.event).filter(event => event !== undefined)
      const lastUser = events.findLastIndex(event => event.type === 'user/message')
      const turn = events.slice(lastUser + 1)
      const segments = []
      const assistantText = turn
        .filter(event => event.type === 'assistant/message')
        .map(event => textOf(event.data?.message?.content))
        .filter(part => part !== '')
        .join('\n\n')
        .trim()
      if (assistantText !== '') segments.push({ source: '助手', text: assistantText })
      const toolTexts = turn
        .filter(event => event.type === 'tool/result')
        .map(event => textOf(event.data?.message?.content))
        .filter(part => part !== '')
      if (toolTexts.length > 0) segments.push({ source: '工具输出', text: toolTexts[toolTexts.length - 1] })
      if (lastUser >= 0) {
        const userText = textOf(events[lastUser].data?.content)
        if (userText !== '') segments.push({ source: '你的上一条', text: userText })
      }
      return segments.slice(0, 3)
    } catch {
      return []
    }
  }

  /**
   * Announces a watch-state change on Feishu.
   *
   * Called from both the `/relay` command and the web status bar so the two
   * entry points cannot drift. Delivery is best effort: the state change already
   * happened, and a failed receipt must not be reported as a failed toggle —
   * the caller turns the returned reason into a warning instead.
   *
   * @returns undefined on delivery, or a short reason on failure.
   */
  async function announceWatchChange(sessionId, watched) {
    const id = String(sessionId)
    try {
      const title = await sessionLookup.titleOf(id).catch(() => undefined)
      const pendingCount = Object.values(state.snapshot().requests ?? {})
        .filter(request => String(request?.sessionId) === id && request?.state === 'pending').length
      const text = renderWatchNotice({
        title,
        watched,
        channelReady: bridge.isReady() === true,
        pendingCount,
        bridgeUnwatched: settings.bridgeUnwatched !== false,
      })
      const sent = await bridge.send(text, relayKey('w', `${id}:${watched ? 'on' : 'off'}:${String(Date.now())}`))
      // This notice invites a quoted reply, so its id has to lead back to the session.
      await state.rememberMessage(sent?.data?.message_id, id).catch(() => {})
      return undefined
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      logger?.warn?.(`[dsh-feishu-relay] watch notice failed: ${reason}`)
      return reason
    }
  }

  inbound = createInbound({
    state, bridge, config: settings, logger,
    labelOf,
    /**
     * Writes the question's own document section before the card goes out, so the card
     * can link to the full reasoning instead of squeezing it into eight lines.
     */
    questionDoc: ensureQuestionDoc,
    /** Sessions whose turn is currently running, newest last. */
    running: () => [...runningSessions],
    /** One line about what a running session is doing right now. */
    progressOf: async (sessionId) => {
      try {
        const page = await sessionsApi().events({ address: { kind: 'session', sessionId }, maxMessages: 30 }, abort())
        const events = (page.records ?? []).map(record => record.event).filter(event => event !== undefined)
        const lastUser = events.findLastIndex(event => event.type === 'user/message')
        const turn = events.slice(lastUser + 1)
        const tools = turn
          .filter(event => event.type === 'tool/call')
          .map(event => String(event.data?.name ?? 'tool'))
        const text = turn
          .filter(event => event.type === 'assistant/message')
          .map(event => (event.data?.message?.content ?? [])
            .filter(block => block?.type === 'text').map(block => block.text).join(' '))
          .filter(part => part !== '')
          .at(-1) ?? ''
        const head = text.trim().split('\n')[0].slice(0, 60)
        const toolPart = tools.length === 0 ? '尚未调用工具' : `已调用 ${tools.length} 次，最近：${tools.at(-1)}`
        return head === '' ? toolPart : `${toolPart} · ${head}`
      } catch {
        return '无法读取进度'
      }
    },
    /** Stops the running turn of one session. */
    stop: async (sessionId) => {
      try {
        sessionsApi().cancel({ sessionId })
        return true
      } catch (error) {
        logger?.warn?.(`cancel failed for ${sessionId}: ${String(error)}`)
        return false
      }
    },
    /** `/relay sessions` sent from the phone: one message, every watched session. */
    overview: async () => {
      const watched = state.watchedSessions()
      const snap = notices.snapshot()
      const clock = (ms) => {
        const date = new Date(Number(ms) || Date.now())
        return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
      }
      const lines = [`${PREFIX.overview}${watched.length} 个会话`]
      if (watched.length === 0) lines.push('（当前没有会话在值守）')
      for (const id of watched.slice(0, 10)) {
        const title = await labelOf(id)
        const mine = snap.notices.filter(item => item.sessionId === String(id))
        const waiting = mine.filter(item =>
          item.state === 'pending' && (item.kind === 'question' || item.kind === 'approval'))
        const last = mine.length === 0 ? undefined : mine[mine.length - 1]
        const state = waiting.length > 0
          ? `待回复 ${waiting.length} 条（${waiting[0].kind === 'approval' ? '审批' : '提问'}）`
          : '无待办'
        lines.push(`${title} · ${String(id).slice(-8)} — ${state}${last === undefined ? '' : ` · 最近 ${clock(last.at)}`}`.trim())
      }
      if (watched.length > 10) lines.push(`…另有 ${watched.length - 10} 个会话`)
      return lines.join('\n')
    },
    prompt: async ({ requestId, sessionId, mode, text }) => {
      await sessionsApi().prompt({ requestId, sessionId, mode, content: [{ type: 'text', text }] }, abort())
    },
    isArchived: (sessionId) => {
      try { return ctx.workspaceRegistry.archivedSessionIds.includes(sessionId) } catch { return false }
    },
    sessionExists: (sessionId) => {
      try { return ctx.agents.get(sessionId) !== undefined } catch { return true }
    },
    listSessions,
  })

  ctx.effect(() => {
    let disposed = false
    /** Stops the sign-in watcher; set once the channel starts. */
    let watching
    void (async () => {
      try {
        await state.load()
        for (const sessionId of settings.watchedSessions ?? []) await state.watch(String(sessionId))
        await state.acquireLock()
      } catch (error) {
        logger.warn(`${error instanceof Error ? error.message : String(error)}`)
        return
      }
      if (disposed) return
      // Signing in through @deepseek-ai/dsh-feishu is the whole setup, and the only
      // source of authority: no setting names an owner.
      if (settings.ownerOpenId !== undefined && settings.ownerOpenId !== '') {
        logger.warn('ownerOpenId 已不再使用：授权者固定为 @deepseek-ai/dsh-feishu 当前登录的用户')
      }
      const owner = await resolveOwner({ runCli: (args) => bridge.runCli(args) })
      if (owner.openId === undefined) {
        logger.warn(`${owner.reason}; plugin stays idle`)
        identity.settle.reject(new Error(owner.reason))
        return
      }
      bridgeConfig.ownerOpenId = owner.openId
      logger.info(`owner ${describeIdentity(owner)} (from @deepseek-ai/dsh-feishu sign-in)`)
      identity.settle.resolve()
      if (disposed) return
      // Rebuild the web status bar from the durable store after a reload.
      notices.restore(state.snapshot().requests, settings.maxPendingAgeMs ?? 900000)
      bridge.start()

      // Keep following the sign-in: a new user or a re-linked app leaves the channel
      // and the recorded owner pointing at an identity nobody uses any more.
      watching = createSignInWatcher({
        readOwner: () => resolveOwner({ runCli: (args) => bridge.runCli(args) }),
        intervalMs: settings.identityCheckMs,
        onChange: (change) => {
          const was = change.from === undefined ? '（未登录）' : describeIdentity(change.from)
          logger.info(`sign-in changed (${change.kind}): ${was} -> ${describeIdentity(change.owner)}; restarting the event channel`)
          bridgeConfig.ownerOpenId = change.owner.openId
          // The recorded conversation belongs to the previous app or user.
          void state.setChatId('').catch(() => {})
          bridge.restart()
        },
        onLost: (change) => {
          logger.warn(`${change.reason}; event channel stopped, plugin stays idle`)
          bridge.stop()
        },
      })
      watching.seed(owner)
      watching.start()
    })()
    return async () => {
      disposed = true
      watching?.stop()
      // Once this plugin is gone no waiter can be answered; settle them so the
      // pending tool call fails closed instead of hanging until its timeout.
      for (const [, waiter] of waits) {
        try { waiter.resolve(undefined) } catch { /* already settled */ }
      }
      waits.clear()
      bridge.stop()
      await state.releaseLock().catch(() => {})
    }
  }, 'dsh-feishu-relay: event channel, lock and state')

  ctx.effect(() => {
    void refreshSessionOrigins()
    const timer = setInterval(() => { void refreshSessionOrigins() }, 30000)
    if (typeof timer.unref === 'function') timer.unref()
    return () => clearInterval(timer)
  }, 'dsh-feishu-relay: session origin cache')

  // Both services are optional, but a one-shot `ctx.get` snapshot would disable
  // the web half forever when the service appears after this plugin. `inject`
  // keeps the scope alive and re-enters whenever the service comes and goes.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => registerNoticeRoute(webCtx.webServer, {
      notices,
      listWatched: () => state.watchedSessions(),
      channel: () => (bridge.isReady() === true ? 'ready' : 'down'),
      approvalTimeoutMs: Number(settings.approvalTimeoutMs) || 600000,
      webPollMs: Number(settings.webPollMs) || 2000,
      webToastMs: Number(settings.webToastMs) || 10000,
      setWatched: async (sessionId, watched) => {
        const id = String(sessionId)
        const next = watched === true
        // The web circle polls and toggles; only a real transition may push a
        // receipt, otherwise every click-on-an-already-on session spams Feishu.
        if (state.isWatched(id) === next) return
        if (next) await state.watch(id)
        else await state.unwatch(id)
        await announceWatchChange(id, next)
      },
    }), 'dsh-feishu-relay: web notice route')

    webCtx.effect(() => {
      // The sweep must never expire an approval the host still accepts.
      const approvalTimeout = Number(settings.approvalTimeoutMs) || 600000
      const sweepAge = Math.max(Number(settings.maxPendingAgeMs) || 900000, approvalTimeout + 60000)
      const runSweep = () => {
        // A request with a live waiter can still be answered, so neither its web
        // notice nor its durable row may be expired under it.
        notices.sweep(sweepAge, { skip: (id) => waits.has(id) })
        const cutoff = Date.now() - sweepAge
        for (const [id, request] of Object.entries(state.snapshot().requests ?? {})) {
          if (request?.state !== 'pending' || waits.has(id)) continue
          if ((Number(request.at) || 0) < cutoff) void state.setRequestState(id, 'expired')
        }
      }
      const timer = setInterval(runSweep, 30000)
      if (typeof timer.unref === 'function') timer.unref()
      return () => clearInterval(timer)
    }, 'dsh-feishu-relay: stale notice sweep')
  })

  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.effect(() => commandCtx.commands.register({
      name: 'relay',
      description: 'Toggle Feishu relay for this session (questions and approvals go to Feishu)',
      input: { hint: 'on | off | status' },
      async handler({ agent, rawInput }) {
        const sessionId = String(agent.session?.id ?? '')
        const verb = String(rawInput ?? '').trim().toLowerCase()
        if (verb === 'on') {
          // Repeating `/relay on` on an already-watched session must not send a
          // second receipt: the phone already has the confirmation.
          if (state.isWatched(sessionId)) {
            return { kind: 'success', text: '本会话已处于飞书值守。' }
          }
          await state.watch(sessionId)
          // Turning the relay on is also a web status bar wake-up: pick up every
          // still-pending request so the page shows what is already waiting.
          notices.restore(state.snapshot().requests, settings.maxPendingAgeMs ?? 900000)
          const failed = await announceWatchChange(sessionId, true)
          return {
            kind: 'success',
            text: failed === undefined
              ? '本会话已开启飞书值守：提问与审批将走飞书（网页不再弹卡片）。'
              : `已开启飞书值守，但飞书通知发送失败：${failed}`,
          }
        }
        if (verb === 'off') {
          if (!state.isWatched(sessionId)) {
            return { kind: 'success', text: '本会话本就未开启飞书值守。' }
          }
          await state.unwatch(sessionId)
          const failed = await announceWatchChange(sessionId, false)
          return {
            kind: 'success',
            text: failed === undefined ? '本会话已关闭飞书值守。' : `已关闭飞书值守，但飞书通知发送失败：${failed}`,
          }
        }
        if (verb === 'test') {
          try {
            const sent = await bridge.send(`${PREFIX.watch}连通性测试 · ${await labelOf(sessionId)}\n收到这条说明发送链路正常。`, relayKey('t', `${sessionId}:${String(Date.now())}`))
            // The test card is quoted to answer it, exactly like the watch notice.
            await state.rememberMessage(sent?.data?.message_id, sessionId).catch(() => {})
            return { kind: 'success', text: '已发送测试消息到飞书。' }
          } catch (error) {
            return { kind: 'error', text: `发送失败：${error instanceof Error ? error.message : String(error)}` }
          }
        }
        if (verb === '' || verb === 'status') {
          const watched = state.isWatched(sessionId)
          return { kind: 'success', text: `${watched ? '本会话处于飞书值守。' : '本会话未开启飞书值守。'}（通道：${bridge.isReady() ? 'ready' : 'not-ready'}）` }
        }
        return { kind: 'error', text: '用法：/relay on | off | status | test' }
      },
    }), 'dsh-feishu-relay: /relay command')
  })

  ctx.on('user-questions/request', questionResponder, { prepend: true })
  ctx.on('approval/request', approvalResponder, { prepend: true })
  ctx.on('api-session/status', (sessionId, running) => {
    const id = String(sessionId)
    if (running) {
      runningSessions.add(id)
      if (!turnStart.has(id)) turnStart.set(id, Date.now())
    }
    else runningSessions.delete(id)
    void notifier.handleStatus(id, running)
  })
  ctx.on('api-session/error', (sessionId, message) => { void notifier.handleError(String(sessionId), String(message)) })
}

function createFileLogger(base, dir) {
  const file = join(dir, 'relay.log')
  const write = (level, text) => {
    try {
      mkdirSync(dir, { recursive: true })
      try { if (statSync(file).size > 1_000_000) renameSync(file, `${file}.1`) } catch { /* first write */ }
      appendFileSync(file, `${localDate()} ${localClock()} ${level} ${text}\n`)
    } catch { /* logging must never fail the plugin */ }
  }
  return {
    info(text) { write('INFO', text); base?.info?.(text) },
    warn(text) { write('WARN', text); base?.warn?.(text) },
  }
}
