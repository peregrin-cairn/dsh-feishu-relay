import { findWorkspaceFiles } from './attachments.js'
import { relayKey } from './keys.js'

/** Sends workspace files referenced by a finished turn's tool calls. */
export function createDeliverables({ reader, bridge, logger, config = {}, workdir }) {
  return async function deliverables(sessionId, key) {
    if (config.attachFiles === false) return
    const argsText = await reader.readDeliverableArgs(sessionId)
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
}
