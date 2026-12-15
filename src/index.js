import { homedir } from 'node:os'
import { join } from 'node:path'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { createFeishuBridge } from './bridge.js'
import { createStateStore } from './state.js'
import { createQuestionResponder } from './questions.js'
import { createApprovalResponder } from './approvals.js'
import { createNotifier } from './notifier.js'
import { createInbound, isRelayDirective } from './commands.js'
import { relayKey } from './keys.js'
import { createNoticeCenter, registerNoticeRoute } from './notice-center.js'
import { createSessionLookup } from './sessions.js'
import { withContent } from './content.js'
import { resolveLarkCli } from './lark-cli.js'
import { renderWatchNotice } from './watch-notice.js'
import { createIdentityGate, createSignInWatcher, describeIdentity, resolveOwner } from './identity.js'
import { PREFIX, renderFailure, renderTurnEnd, sessionLabel } from './format.js'
import { SUMMARY_SYSTEM_PROMPT, buildSummaryPrompt, summarizeTurn } from './summarize.js'
import { localClock, localDate } from './docs.js'
import { Config, normalizeSettings } from './config.js'
import { createDocPublisher } from './doc-publisher.js'
import { createSessionReader } from './session-reader.js'
import { createRelayCommand } from './relay-command.js'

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
  const settings = normalizeSettings(config)
  // `larkCli` is optional: follow the layout @deepseek-ai/dsh-feishu produces so a
  // profile that bundles it needs no path configuration.
  const resolved = resolveLarkCli({ configured: settings.larkCli, anchors: cliAnchors(ctx) })
  if (resolved.path === undefined) {
    ctx.logger?.warn?.(`[dsh-feishu-relay] lark-cli not found (${resolved.reason}); ` +
      'install @deepseek-ai/dsh-feishu, or set larkCli to its absolute path; plugin stays idle')
    return
  }
  settings.larkCli = resolved.path

  const defaultStateDir = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-feishu-relay')
  const configuredStateDir = typeof settings.stateDir === 'string' ? settings.stateDir.trim() : ''
  const stateDir = configuredStateDir === '' ? defaultStateDir : configuredStateDir
  const state = createStateStore({
    dir: stateDir,
    retentionMs: Number(settings.requestRetentionMs) || 7 * 24 * 60 * 60 * 1000,
  })
  const logger = createFileLogger(ctx.logger, stateDir)
  logger.info(`lark-cli resolved (${resolved.source}) -> ${resolved.path}`)
  const notices = createNoticeCenter({ limit: settings.webNoticeLimit })
  /** Session ids whose turn is running; drives `/relay progress` and `/relay stop`. */
  const runningSessions = new Set()
  const waits = new Map()
  const abort = () => new AbortController().signal
  const sessionsApi = () => ctx.sessionController
  /** Cleared whenever the plugin cannot safely act (signed out, lock lost, disposed). */
  let ready = false

  const hasLiveClient = () => {
    try { return ctx.get('typertGateway')?.hasLiveClient?.() === true } catch { return false }
  }

  const sessionLookup = createSessionLookup({ sessionController: sessionsApi(), signal: abort })
  const listSessions = sessionLookup.list
  const describeSession = sessionLookup.describe
  /** When each session's current turn started, for the folded duration line. */
  const turnStart = new Map()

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
    // While the plugin is not fully started (signed out, lock conflict, disposed)
    // leave the request to the host's native flow instead of hanging on a gate that
    // will never resolve.
    if (!ready) return false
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
  const fallbackDelayMs = Math.max(0, Number(settings.fallbackDelayMs) || 0)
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
  const configuredCwd = typeof settings.cwd === 'string' ? settings.cwd.trim() : ''
  const workdir = configuredCwd === '' ? process.cwd() : configuredCwd
  // The owner is resolved after the CLI is reachable, and sends wait on it: a turn
  // that ends in that window would otherwise go out with no recipient.
  const gate = createIdentityGate()
  const bridgeConfig = { ...settings, cwd: workdir }
  const bridge = withContent(createFeishuBridge({
    subprocess: ctx.subprocess,
    config: bridgeConfig,
    logger,
    whenReady: () => gate.wait(),
    // Remember the conversation the bot actually uses, so the audit scripts can read
    // the same thread without anyone configuring its id.
    onChatId: (chatId) => { void state.setChatId(chatId).catch(() => {}) },
    onEvent: (event) => {
      if (settleWaiter(event)) return
      if (inbound !== undefined) {
        Promise.resolve(inbound(event, undefined)).catch((error) => {
          logger.warn(`inbound handler failed: ${String(error)}`)
        })
      }
    },
  }), {
    cwd: workdir,
    logger,
    attach: settings.attachFiles !== false,
    maxFiles: settings.attachMaxFiles,
    maxFileBytes: settings.attachMaxFileBytes,
  })

  function settleWaiter(event) {
    const content = String(event.content ?? '').trim()
    // Phone commands and `!!` instructions always reach the inbound handler; they
    // must not be swallowed as an answer to an unquoted pending question.
    if (isRelayDirective(content)) return false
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
          ).catch(() => {})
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
    contextTail: (sessionId) => reader.contextTail(sessionId),
    waitForAnswer: ({ requestId, feishuMessageIds, currentMessageId, signal }) => new Promise((resolve) => {
      const waiter = { messageIds: [...feishuMessageIds], currentMessageId, allowUnquoted: true, resolve }
      waits.set(requestId, waiter)
      signal?.addEventListener('abort', () => {
        if (waits.get(requestId) === waiter) { waits.delete(requestId); resolve(undefined) }
      }, { once: true })
    }),
  })

  const approvalResponder = createApprovalResponder({
    bridge, state, config: settings, shouldHandle, lookupArgs: (callId, sessionId, toolName) => reader.lookupArgs(callId, sessionId, toolName),
    logger, describeSession, notices,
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

  const reader = createSessionReader({
    sessionsApi: sessionsApi(),
    workdir,
    config: settings,
    logger,
    bridge,
    signal: abort,
  })

  const docPublisher = createDocPublisher({ state, bridge, config: settings, logger })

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
   * Builds the turn-end (or failure) card: summary points, status counters and
   * the full-body link. Never throws — the notifier falls back to a bare header.
   */
  async function composeTurnText(sessionId, error) {
    const id = String(sessionId)
    const label = await labelOf(id)
    const turn = await reader.readTurn(id)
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
    const doc = await docPublisher.ensureSessionDoc(id, label, summary, turn.body, {
      durationMs,
      tools: turn.tools,
      files: turn.files,
    }).catch(() => undefined)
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
    deliverables: reader.deliverables,
    isWatched: (sessionId) => state.isWatched(String(sessionId)),
  })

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
    questionDoc: docPublisher.ensureQuestionDoc,
    /** Sessions whose turn is currently running, newest last. */
    running: () => [...runningSessions],
    /** One line about what a running session is doing right now. */
    progressOf: reader.progressOf,
    /** Stops the running turn of one session. */
    stop: async (sessionId) => {
      try {
        await Promise.resolve(sessionsApi().cancel({ sessionId }))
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
        const stateOf = waiting.length > 0
          ? `待回复 ${waiting.length} 条（${waiting[0].kind === 'approval' ? '审批' : '提问'}）`
          : '无待办'
        lines.push(`${title} · ${String(id).slice(-8)} — ${stateOf}${last === undefined ? '' : ` · 最近 ${clock(last.at)}`}`.trim())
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
    let seeded
    void (async () => {
      try {
        await state.load()
        for (const sessionId of settings.watchedSessions ?? []) await state.watch(String(sessionId))
        await state.acquireLock()
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        logger.warn(reason)
        gate.setUnavailable(reason)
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
        logger.warn(`${owner.reason}; waiting for sign-in`)
        gate.setUnavailable(owner.reason)
      } else {
        bridgeConfig.ownerOpenId = owner.openId
        logger.info(`owner ${describeIdentity(owner)} (from @deepseek-ai/dsh-feishu sign-in)`)
        gate.setOwner(owner)
        ready = true
        // Rebuild the web status bar from the durable store after a reload.
        notices.restore(state.snapshot().requests, settings.maxPendingAgeMs ?? 900000)
        bridge.start()
        seeded = owner
      }
      if (disposed) return

      // Keep following the sign-in even after a signed-out startup: signing in later
      // must bring the relay up without reloading the plugin.
      watching = createSignInWatcher({
        readOwner: () => resolveOwner({ runCli: (args) => bridge.runCli(args) }),
        intervalMs: settings.identityCheckMs,
        onError: (error) => logger.warn(`sign-in watcher failed: ${String(error)}`),
        onChange: (change) => {
          const was = change.from === undefined ? '（未登录）' : describeIdentity(change.from)
          logger.info(`sign-in changed (${change.kind}): ${was} -> ${describeIdentity(change.owner)}; restarting the event channel`)
          bridgeConfig.ownerOpenId = change.owner.openId
          gate.setOwner(change.owner)
          // The recorded conversation belongs to the previous app or user.
          void state.setChatId('').catch(() => {})
          if (ready) {
            bridge.restart()
          } else {
            ready = true
            notices.restore(state.snapshot().requests, settings.maxPendingAgeMs ?? 900000)
            bridge.start()
          }
        },
        onLost: (change) => {
          logger.warn(`${change.reason}; event channel stopped, plugin stays idle`)
          bridgeConfig.ownerOpenId = ''
          gate.setUnavailable(change.reason)
          ready = false
          bridge.stop()
        },
      })
      if (seeded !== undefined) watching.seed(seeded)
      watching.start()
    })()
    return async () => {
      disposed = true
      ready = false
      gate.setUnavailable('plugin disposed')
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
          if ((Number(request.at) || 0) < cutoff) {
            void state.setRequestState(id, 'expired').catch((error) => {
              logger.warn(`expiring request ${id} failed: ${String(error)}`)
            })
          }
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
      handler: createRelayCommand({ state, notices, bridge, labelOf, announceWatchChange, settings }),
    }), 'dsh-feishu-relay: /relay command')
  })

  ctx.on('user-questions/request', questionResponder, { prepend: true })
  ctx.on('approval/request', approvalResponder, { prepend: true })
  ctx.on('api-session/status', (sessionId, running) => {
    const id = String(sessionId)
    if (running) {
      runningSessions.add(id)
      if (!turnStart.has(id)) turnStart.set(id, Date.now())
    } else {
      runningSessions.delete(id)
    }
    void Promise.resolve()
      .then(() => notifier.handleStatus(id, running))
      .catch((error) => logger.warn(`notifier failed for ${id}: ${String(error)}`))
      .finally(() => { if (!running) turnStart.delete(id) })
  })
  ctx.on('api-session/error', (sessionId, message) => {
    void Promise.resolve(notifier.handleError(String(sessionId), String(message)))
      .catch((error) => logger.warn(`notifier error handling failed: ${String(error)}`))
  })
}

function createFileLogger(base, dir) {
  const file = join(dir, 'relay.log')
  let dirReady = false
  let size
  const write = (level, text) => {
    try {
      if (!dirReady) {
        mkdirSync(dir, { recursive: true })
        dirReady = true
        try { size = statSync(file).size } catch { size = 0 }
      }
      if (size !== undefined && size > 1_000_000) {
        renameSync(file, `${file}.1`)
        size = 0
      }
      const line = `${localDate()} ${localClock()} ${level} ${text}\n`
      appendFileSync(file, line)
      size = (size ?? 0) + Buffer.byteLength(line)
    } catch {
      // Logging must never fail the plugin; retry directory setup next time.
      dirReady = false
    }
  }
  return {
    info(text) { write('INFO', text); base?.info?.(text) },
    warn(text) { write('WARN', text); base?.warn?.(text) },
  }
}
