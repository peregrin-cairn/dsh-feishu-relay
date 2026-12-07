/**
 * One place that turns a session id into a display name.
 *
 * Three call sites used to resolve titles on their own (the question label, the
 * approval label, and the turn-end notification), which meant three slightly
 * different fallbacks. They all read the projection first, then the working
 * directory's leaf, then the id suffix.
 */
export function createSessionLookup({ sessionController, signal = () => new AbortController().signal }) {
  async function list() {
    return (await sessionController.list({}, signal())).items
  }

  async function titleOf(sessionId) {
    const id = String(sessionId)
    try {
      const item = (await list()).find(row => String(row.sessionId) === id)
      const projection = await sessionController.projections({ sessionId: id }, signal()).catch(() => undefined)
      return projection?.values?.title ?? item?.cwd?.split(/[\\/]/).pop() ?? id.slice(-8)
    } catch {
      return id.slice(-8)
    }
  }

  async function describe(sessionId) {
    const id = String(sessionId)
    return `${await titleOf(id)} · 会话 ${id.slice(-8)}`
  }

  return { list, titleOf, describe }
}
