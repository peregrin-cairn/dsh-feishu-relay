import { findWorkspaceFiles } from './attachments.js'
import { dropNarration, tailClamp } from './format.js'
import { relayKey } from './keys.js'

const CACHE_TTL_MS = 300

function textOf(content) {
  return (content ?? [])
    .filter(block => block?.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()
}

/**
 * Reads one session's event page for every consumer in the plugin.
 *
 * A single turn can ask for the same page several times (summary, document body,
 * deliverables, question background). A very short TTL keeps those reads coherent
 * and avoids repeating the host call without serving stale progress for long.
 */
export function createSessionReader({
  sessionsApi,
  workdir,
  config = {},
  logger,
  bridge,
  signal = () => new AbortController().signal,
}) {
  const cache = new Map()

  async function readEvents(sessionId, maxMessages) {
    const key = String(sessionId)
    const hit = cache.get(key)
    if (hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS && hit.maxMessages >= maxMessages) {
      return hit.events
    }
    const page = await sessionsApi.events({ address: { kind: 'session', sessionId: key }, maxMessages }, signal())
    const events = (page.records ?? []).map(record => record.event).filter(event => event !== undefined)
    cache.set(key, { at: Date.now(), maxMessages, events })
    return events
  }

  async function readTurn(sessionId) {
    try {
      const events = await readEvents(sessionId, 40)
      const lastUser = events.findLastIndex(event => event.type === 'user/message')
      const turn = events.slice(lastUser + 1)
      const body = turn
        .filter(event => event.type === 'assistant/message')
        .map(event => textOf(event.data?.message?.content))
        .filter(part => part !== '')
        .join('\n\n')
        .trim()
      const toolCalls = turn.filter(event => event.type === 'tool/call')
      const tools = toolCalls.length
      const argsText = toolCalls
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

  async function readBackgroundSegments(sessionId) {
    const events = await readEvents(sessionId, 30)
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
  }

  async function contextTail(sessionId) {
    const configured = Number(config.backgroundChars)
    const limit = Number.isFinite(configured) ? configured : 200
    if (limit <= 0) return undefined
    const segments = await readBackgroundSegments(sessionId).catch(() => [])
    if (segments.length === 0) return undefined
    const shares = [0.6, 0.25, 0.15]
    return segments.map((segment, index) => {
      const clean = dropNarration(segment.text)
      if (clean === '') return undefined
      const cap = Math.max(120, Math.floor(limit * (shares[index] ?? 0.15)))
      const text = clean.length > cap ? `…${tailClamp(clean, cap - 1)}` : clean
      return `［${segment.source}］${text}`
    }).filter((segment) => segment !== undefined).join('\n\n')
  }

  async function lookupArgs(callId, sessionId, toolName) {
    try {
      const events = await readEvents(sessionId, 120)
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
      if (pending.length !== 1) return undefined
      const only = pending[0]
      return typeof only?.data?.arguments === 'string' ? only.data.arguments : undefined
    } catch (error) {
      logger?.warn?.(`approval argument lookup failed: ${String(error)}`)
      return undefined
    }
  }

  async function progressOf(sessionId) {
    try {
      const events = await readEvents(sessionId, 30)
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
  }

  async function deliverables(sessionId, key) {
    if (config.attachFiles === false) return
    const events = await readEvents(sessionId, 40)
    const lastUser = events.findLastIndex(event => event.type === 'user/message')
    const argsText = events
      .slice(lastUser + 1)
      .filter(event => event.type === 'tool/call')
      .map(event => String(event.data?.arguments ?? ''))
      .join('\n')
    if (argsText === '') return
    const configuredLimit = Number(config.attachMaxFiles)
    const limit = Number.isFinite(configuredLimit) ? Math.max(0, Math.min(20, configuredLimit)) : 3
    if (limit === 0) return
    const configuredBytes = Number(config.attachMaxFileBytes)
    const maxFileBytes = Number.isFinite(configuredBytes) ? Math.max(0, configuredBytes) : 2 * 1024 * 1024
    const files = findWorkspaceFiles(argsText, workdir, { maxFiles: limit, maxFileBytes })
      .filter(file => file.attached)
    for (const file of files) {
      try {
        await bridge.sendFile(file.relative, relayKey('dl', `${key}:${file.relative}`))
        logger?.info?.(`deliverable sent: ${file.relative}`)
      } catch (error) {
        logger?.warn?.(`deliverable ${file.relative} failed: ${String(error)}`)
      }
    }
  }

  return { readEvents, readTurn, contextTail, lookupArgs, progressOf, deliverables }
}
