import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * `chatId` is recorded, never configured: sending to an open id creates the private
 * conversation on first use, and its id is needed by the audit scripts.
 */
/**
 * `outbound` maps each message the plugin sent to the session it belongs to.
 *
 * Quoting a card is how a person targets a session from the phone, and most cards
 * are notifications rather than pending requests, so the id alone has to be enough.
 */
const EMPTY = { cursor: {}, requests: {}, watched: [], docs: {}, chatId: '', outbound: {} }

export function createStateStore({
  dir,
  now = Date.now,
  pid = process.pid,
  isAlive = defaultIsAlive,
  retentionMs = 7 * 24 * 60 * 60 * 1000,
}) {
  const file = join(dir, 'state.json')
  const lockFile = join(dir, 'relay.lock')
  const keepMs = Number(retentionMs) > 0 ? Number(retentionMs) : 7 * 24 * 60 * 60 * 1000
  let data = structuredClone(EMPTY)

  const store = {
    dir,
    async load() {
      mkdirSync(dir, { recursive: true })
      if (existsSync(file)) {
        try { data = { ...structuredClone(EMPTY), ...JSON.parse(readFileSync(file, 'utf8')) } }
        catch { data = structuredClone(EMPTY) }
      }
      return store
    },
    async save() {
      mkdirSync(dir, { recursive: true })
      pruneRequests(data, keepMs, now())
      pruneOutbound(data, keepMs, now())
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(data))
      renameSync(tmp, file)
    },
    async beginMessage(messageId) {
      if (data.cursor[messageId] !== undefined) return false
      data.cursor[messageId] = { state: 'processing', at: now() }
      await store.save()
      return true
    },
    async finishMessage(messageId) {
      if (data.cursor[messageId] !== undefined) data.cursor[messageId].state = 'done'
      pruneCursor(data)
      await store.save()
    },
    async putRequest(request) {
      data.requests[request.requestId] = { state: 'pending', at: now(), ...request }
      await store.save()
    },
    /**
     * Records that `messageId` was sent for `sessionId`.
     *
     * `at` exists for the retention test; the caller never passes it.
     */
    async rememberMessage(messageId, sessionId, { at } = {}) {
      const id = String(messageId ?? '').trim()
      const session = String(sessionId ?? '').trim()
      // An empty id would make every reply match the first record.
      if (id === '' || session === '') return
      data.outbound = data.outbound ?? {}
      data.outbound[id] = { sessionId: session, at: typeof at === 'number' ? at : now() }
      await store.save()
    },
    /** The session a sent message belongs to, or undefined once it has aged out. */
    findSessionByFeishuMessage(messageId) {
      const id = String(messageId ?? '').trim()
      if (id === '') return undefined
      const record = data.outbound?.[id]
      if (record === undefined) return undefined
      if (now() - Number(record.at) > keepMs) return undefined
      return record.sessionId
    },
    async findByFeishuMessage(messageId) {
      return Object.values(data.requests).find(r => (r.feishuMessageIds ?? []).includes(messageId))
    },
    async setRequestState(requestId, state) {
      if (data.requests[requestId] !== undefined) data.requests[requestId].state = state
      await store.save()
    },
    async watch(sessionId) {
      if (!data.watched.includes(sessionId)) {
        data.watched.push(sessionId)
        await store.save()
      }
    },
    async unwatch(sessionId) {
      if (data.watched.includes(sessionId)) {
        data.watched = data.watched.filter(id => id !== sessionId)
        await store.save()
      }
    },
    isWatched(sessionId) {
      return data.watched.includes(sessionId)
    },
    watchedSessions() {
      return [...data.watched]
    },
    /**
     * Which daily document a session is writing to, keyed by `session:date`.
     *
     * Persisted on purpose: an in-memory map was lost on every plugin reload, so
     * the next turn created a second document with the same title instead of
     * appending to the first.
     */
    async getDoc(key) {
      return data.docs?.[key]
    },
    async setDoc(key, value) {
      data.docs = data.docs ?? {}
      data.docs[key] = value
      await store.save()
    },
    /** What the last successful send reported; '' until the first message goes out. */
    getChatId() {
      return typeof data.chatId === 'string' ? data.chatId : ''
    },
    async setChatId(value) {
      const next = String(value ?? '').trim()
      // Sending repeats this on every message, so only a real change touches the file.
      // An empty string is a real change after logout or an app switch.
      if (next === data.chatId) return
      data.chatId = next
      await store.save()
    },
    async acquireLock() {
      mkdirSync(dir, { recursive: true })
      if (existsSync(lockFile)) {
        let held
        try { held = JSON.parse(readFileSync(lockFile, 'utf8')) } catch { held = undefined }
        if (held !== undefined && held.pid !== pid && isAlive(held.pid)) {
          throw new Error(`dsh-feishu-relay is already running (pid ${held.pid})`)
        }
      }
      writeFileSync(lockFile, JSON.stringify({ pid, at: now() }))
    },
    async releaseLock() {
      if (!existsSync(lockFile)) return
      try { if (JSON.parse(readFileSync(lockFile, 'utf8')).pid === pid) rmSync(lockFile) } catch { /* ignore */ }
    },
    snapshot() { return structuredClone(data) },
  }
  return store
}

function pruneCursor(data, keep = 500) {
  const ids = Object.keys(data.cursor)
  if (ids.length <= keep) return
  for (const id of ids.slice(0, ids.length - keep)) delete data.cursor[id]
}

function pruneRequests(data, maxAgeMs = 7 * 24 * 60 * 60 * 1000, nowMs = Date.now()) {
  for (const [requestId, request] of Object.entries(data.requests ?? {})) {
    const at = typeof request?.at === 'number' ? request.at : nowMs
    if (nowMs - at > maxAgeMs) delete data.requests[requestId]
  }
}

/**
 * Drops sent-message records past the retention period.
 *
 * Without this the map grows for every card the relay ever sent, in a file read on
 * every start.
 */
function pruneOutbound(data, maxAgeMs, nowMs = Date.now()) {
  const outbound = data.outbound
  if (outbound === undefined || outbound === null) return
  for (const [messageId, record] of Object.entries(outbound)) {
    if (nowMs - Number(record?.at) > maxAgeMs) delete outbound[messageId]
  }
}

function defaultIsAlive(target) {
  try { process.kill(target, 0); return true } catch { return false }
}
