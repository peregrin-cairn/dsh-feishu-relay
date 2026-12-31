const KINDS = new Set(['question', 'approval', 'notify'])
const STATES = new Set(['pending', 'done', 'expired', 'failed'])

/**
 * Sessions' worth of records the buffer holds before it evicts globally.
 *
 * Capacity applies per session, so one busy session cannot empty another's
 * panel. Multiplying it keeps a long-lived process from growing without bound
 * when many sessions each leave a few records behind.
 */
const GLOBAL_SESSIONS = 4

export const NOTICE_ROUTE = '/dsh-feishu-relay/notices'
export const WATCH_ROUTE = '/dsh-feishu-relay/watch'

/**
 * Display-only projection of what this plugin sent to Feishu.
 *
 * `state.json` stays the single source of truth for request lifecycle; this
 * buffer exists so the web page can show a status bar without reading the
 * session log. It is intentionally memory-only: a restart drops it and
 * `restore()` rebuilds the pending entries from the state store.
 */
export function createNoticeCenter({ limit = 50, now = Date.now } = {}) {
  let rev = 0
  let items = []
  const capacity = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 50

  function push(input = {}) {
    rev += 1
    const notice = {
      id: String(input.id ?? `n:${rev}`),
      requestId: String(input.requestId ?? input.id ?? `n:${rev}`),
      rev,
      kind: KINDS.has(input.kind) ? input.kind : 'notify',
      sessionId: String(input.sessionId ?? ''),
      title: clip(input.title, 40),
      preview: clip(input.preview, 120),
      at: Number.isFinite(input.at) ? Number(input.at) : now(),
      state: STATES.has(input.state) ? input.state : 'pending',
      note: input.note === undefined ? undefined : clip(input.note, 40),
    }
    items.push(notice)
    trim(notice.sessionId)
    return { ...notice }
  }

  /**
   * Keep `capacity` records for `sessionId`, then the global ceiling.
   *
   * The panel reads one session at a time, so a shared FIFO made a second
   * watched session look like it had never sent anything.
   */
  function trim(sessionId) {
    let mine = 0
    for (const item of items) if (item.sessionId === sessionId) mine += 1
    if (mine > capacity) {
      let excess = mine - capacity
      items = items.filter((item) => {
        if (excess === 0 || item.sessionId !== sessionId) return true
        excess -= 1
        return false
      })
    }
    const ceiling = capacity * GLOBAL_SESSIONS
    if (items.length > ceiling) items = items.slice(items.length - ceiling)
  }

  /** Move one id, or every id in a batch, to a terminal state. */
  function complete(ids, state) {
    const wanted = new Set((Array.isArray(ids) ? ids : [ids]).filter(id => id !== undefined).map(String))
    if (wanted.size === 0) return 0
    const next = STATES.has(state) ? state : 'done'
    let touched = 0
    for (const item of items) {
      if (wanted.has(item.id)) { item.state = next; touched += 1 }
    }
    return touched
  }

  /** Anything still pending past the deadline can never be answered now. */
  function sweep(maxAgeMs, { skip } = {}) {
    const deadline = now() - Math.max(1000, Number(maxAgeMs) || 0)
    let touched = 0
    for (const item of items) {
      if (item.state !== 'pending' || item.at >= deadline) continue
      if (typeof skip === 'function' && skip(item.requestId) === true) continue
      item.state = 'expired'
      touched += 1
    }
    return touched
  }

  function snapshot() {
    return { rev, notices: items.map(item => ({ ...item })) }
  }

  /**
   * Rebuild pending entries after a plugin reload, from the durable store.
   * Entries older than `maxAgeMs` are skipped: they can no longer be answered,
   * and showing them as pending would flash a false "waiting" state.
   */
  function restore(requests, maxAgeMs = 24 * 60 * 60 * 1000) {
    const deadline = now() - Math.max(1000, Number(maxAgeMs) || 0)
    for (const [requestId, request] of Object.entries(requests ?? {})) {
      if (request?.state !== 'pending') continue
      if (Number.isFinite(request.at) && Number(request.at) < deadline) continue
      // restore() also runs when a session is watched again; never duplicate an
      // request (question notices carry a per-question suffix on their id).
      if (items.some(item => item.requestId === requestId)) continue
      push({
        id: requestId,
        requestId,
        kind: request.kind,
        sessionId: request.sessionId,
        title: `会话 ${String(request.sessionId ?? '').slice(-8)}`,
        preview: request.kind === 'approval' ? '审批（重启前挂起）' : '提问（重启前挂起）',
        at: Number.isFinite(request.at) ? Number(request.at) : now(),
        // Nothing can answer these any more: the waiter lived in the previous
        // process. Showing them as pending would send the person to Feishu for a
        // request that will never be read.
        state: 'expired',
        note: 'restored',
      })
    }
  }

  return { push, complete, sweep, snapshot, restore, get rev() { return rev } }
}

/**
 * The read-only route the web page polls. `auth: 'required'` keeps anonymous
 * callers out; the owner check keeps a paired remote browser from reading
 * another person's session titles.
 */
export function registerNoticeRoute(webServer, {
  notices,
  listWatched = () => [],
  channel = () => 'unknown',
  approvalTimeoutMs = 600000,
  setWatched,
  webPollMs = 2000,
  webToastMs = 10000,
}) {
  const readApprovalTimeoutMs = () => {
    const value = typeof approvalTimeoutMs === 'function' ? approvalTimeoutMs() : approvalTimeoutMs
    return Number(value) || 600000
  }
  const disposeRead = webServer.register({
    kind: 'exact',
    path: NOTICE_ROUTE,
    auth: 'required',
    resource: async (request, peer) => {
      if (peer === undefined || peer.principal?.kind !== 'owner') return json(403, { error: 'forbidden' })
      const snap = notices.snapshot()
      return json(200, {
        rev: snap.rev,
        notices: snap.notices,
        watching: listWatched().map(String),
        channel: channel(),
        approvalTimeoutMs: readApprovalTimeoutMs(),
        webPollMs: Number(webPollMs) > 0 ? Number(webPollMs) : 2000,
        webToastMs: Number(webToastMs) > 0 ? Number(webToastMs) : 10000,
      })
    },
  })

  // Resource routes answer GET/HEAD only, so the status bar's on/off switch needs
  // its own handler route.
  const disposeWrite = setWatched === undefined ? () => {} : webServer.register({
    kind: 'exact',
    path: WATCH_ROUTE,
    auth: 'required',
    handler: async (req, res, peer) => {
      const send = (status, body) => {
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(body))
      }
      if (peer === undefined || peer.principal?.kind !== 'owner') { send(403, { error: 'forbidden' }); return }
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST', 'cache-control': 'no-store' }); res.end(); return }
      let body
      try { body = JSON.parse(await readBody(req, 4096)) } catch { send(400, { error: 'bad json' }); return }
      const sessionId = String(body?.sessionId ?? '').trim()
      if (sessionId === '') { send(400, { error: 'sessionId required' }); return }
      try {
        await setWatched(sessionId, body?.watched === true)
      } catch (error) {
        send(500, { error: String(error instanceof Error ? error.message : error) })
        return
      }
      send(200, { ok: true, watching: listWatched().map(String) })
    },
  })

  return () => { disposeRead(); disposeWrite() }
}

function readBody(req, limit) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) { rejectBody(new Error('body too large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', rejectBody)
  })
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function clip(value, max) {
  const text = value === undefined || value === null ? '' : String(value)
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
