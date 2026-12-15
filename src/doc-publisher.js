import {
  buildSearchArgs,
  dailyDocTitle,
  localClock,
  localDate,
  localStamp,
  pickDocByTitle,
  publishTurnSection,
  questionSection,
  sectionMarkdown,
  sessionDocTitle,
  shouldRoll,
} from './docs.js'

/**
 * Owns where a session's Feishu document lives and how one section is appended.
 *
 * State keeps the current token, so a healthy turn skips the title search entirely
 * (the search is only a recovery path after a reload, a wiped state file, or a
 * failed write). Writes for one session are serialized so two concurrent sections
 * cannot create two documents with the same title.
 */
export function createDocPublisher({ state, bridge, config, logger }) {
  const settings = config ?? {}
  const locks = new Map()
  const docCache = new Map()

  function enqueue(key, task) {
    const previous = locks.get(key) ?? Promise.resolve()
    const run = previous.then(task, task)
    const guard = run.catch(() => {})
    locks.set(key, guard)
    void guard.finally(() => { if (locks.get(key) === guard) locks.delete(key) })
    return run
  }

  async function findDocByTitle(title) {
    try {
      const response = await bridge.runCli(buildSearchArgs({ title }))
      const found = pickDocByTitle(response?.data?.results, title)
      // `null` means the search ran and found nothing; `undefined` means the search
      // itself failed and must not be mistaken for "no document exists".
      if (found === undefined) return null
      return { date: localDate(), token: found.token, url: found.url }
    } catch (error) {
      logger?.warn?.(`document lookup failed: ${String(error)}`)
      return undefined
    }
  }

  async function publishOne({ title, section, docToken, docUrl, folderToken, id }) {
    const published = await publishTurnSection({
      runCli: (args) => bridge.runCli(args),
      docToken,
      docUrl,
      title,
      section,
      folderToken,
      onError: (reason) => logger?.warn?.(`document failed for ${id}: ${reason}`),
    })
    return published
  }

  async function appendDocSection(sessionId, label, build) {
    const mode = settings.docMode ?? 'session'
    if (mode === 'off') return undefined
    const id = String(sessionId)
    return enqueue(id, async () => {
      const date = localDate()
      const perDay = mode === 'daily'
      const shortId = id.slice(-8)
      const docKey = perDay ? `${id}:${date}` : id
      const record = await Promise.resolve(state.getDoc(docKey)).catch(() => undefined)
      const budget = Number(settings.docRollAfterSections) || 0
      const roll = perDay ? false : shouldRoll(record?.sections ?? 0, budget)
      const part = roll ? (Number(record?.part) || 1) + 1 : Number(record?.part) || 1
      const title = perDay
        ? dailyDocTitle({ sessionTitle: label, date })
        : sessionDocTitle({ sessionTitle: label, shortId, part })
      const reusableRecord = perDay
        ? record !== undefined && record.date === date && typeof record.token === 'string' && record.token !== ''
        : record !== undefined && !roll && typeof record.token === 'string' && record.token !== ''
      const section = build(perDay ? localClock() : localStamp())

      const cachedDaily = () => {
        if (!perDay) return undefined
        const cachedDay = docCache.get(id)
        return cachedDay?.date === date ? cachedDay : undefined
      }
      let cached
      if (reusableRecord) {
        cached = record
      } else {
        const found = await findDocByTitle(title)
        if (found === undefined) {
          cached = cachedDaily()
          if (cached === undefined) {
            logger?.warn?.(`document lookup unavailable for ${id}; notification goes out without a link`)
            return undefined
          }
        } else {
          cached = found ?? cachedDaily()
        }
      }
      const write = async (target) => {
        const published = await publishOne({
          title,
          section,
          docToken: target?.token,
          docUrl: target?.url,
          folderToken: settings.docFolderToken,
          id,
        })
        return { published, target }
      }
      let result = await write(cached)
      const retryNeeded = result.published !== undefined
        && result.published.appended === false
        && result.target?.token !== undefined
      if (retryNeeded) {
        // The stored token may be stale or the write transient. Recover once through
        // the title lookup: retry the same document, switch to the canonical result,
        // or create a fresh one only when the search proved none exists.
        logger?.warn?.(`cached document for ${id} rejected the write; resolving again`)
        const searched = await findDocByTitle(title)
        if (searched === undefined) result = await write(result.target)
        else if (searched === null) result = await write(undefined)
        else result = await write(searched)
      }
      const published = result.published
      const writeFailed = published === undefined
        || (result.target?.token !== undefined && published.appended === false)
      if (writeFailed) {
        logger?.warn?.(`document unavailable for ${id}; notification goes out without a link`)
        return undefined
      }
      const matchedRecord = record !== undefined && record.token === published.token ? record : undefined
      const sections = (matchedRecord !== undefined ? Number(matchedRecord.sections ?? 0) : 0) + 1
      const saved = { date, part, sections, token: published.token, url: published.url }
      if (perDay) docCache.set(id, saved)
      await Promise.resolve(state.setDoc(docKey, saved))
        .catch((error) => logger?.warn?.(`document record failed for ${id}: ${String(error)}`))
      return published
    })
  }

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

  async function ensureQuestionDoc(sessionId, label, question, context) {
    if (settings.questionDoc === false) return undefined
    return appendDocSection(sessionId, label, (at) => questionSection({ at, question, context }))
  }

  return { ensureSessionDoc, ensureQuestionDoc }
}
