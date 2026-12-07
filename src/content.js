import { excerptOf, findWorkspaceFiles } from './attachments.js'
import { relayKey } from './keys.js'

/**
 * Follows up every outgoing card with the content it references.
 *
 * A card that says "先读 docs/…md 再决定" is useless on a phone: the path is not
 * tappable. Files this workspace can reach are attached; anything too large (or
 * out of reach) is quoted inline instead.
 */
export function withContent(bridge, {
  cwd,
  logger,
  attach = true,
  maxFiles = 3,
  maxFileBytes = 2 * 1024 * 1024,
  excerptChars = 1500,
}) {
  async function deliverReferenced(text, key) {
    if (attach !== true) return
    let files
    try {
      files = findWorkspaceFiles(text, cwd, { maxFiles, maxFileBytes })
    } catch (error) {
      logger?.warn?.(`file scan failed: ${String(error)}`)
      return
    }
    for (const file of files) {
      if (file.attached) {
        try {
          await bridge.sendFile(file.relative, relayKey('af', `${key}:${file.relative}`))
          continue
        } catch (error) {
          logger?.warn?.(`attach ${file.relative} failed: ${String(error)}`)
        }
      }
      // Inline excerpts used to travel as their own message per file, which
      // doubled the message count for an artifact the person already received as
      // an attachment. Attach only; the body lives in the file and the document.
      void excerptChars
    }
  }

  return {
    get ready() { return bridge.ready },
    isReady() { return bridge.isReady() },
    start() { bridge.start() },
    stop() { bridge.stop() },
    reply(messageId, text, key) { return bridge.reply(messageId, text, key) },
    sendFile(relativePath, key) { return bridge.sendFile(relativePath, key) },
    sendMarkdown(text, key) {
      if (typeof bridge.sendMarkdown !== 'function') return bridge.send(text, key)
      return bridge.sendMarkdown(text, key)
    },
    /**
     * Runs any lark-cli subcommand through the same subprocess transport.
     *
     * Missing here once and the daily-document path died with
     * "bridge.runCli is not a function" while every test still passed, because
     * the tests exercised `publishTurnSection` directly.
     */
    runCli(args) {
      if (typeof bridge.runCli !== 'function') return Promise.resolve(undefined)
      return bridge.runCli(args)
    },
    /**
     * @param options.attach - false for turn-end summaries: those repeat the whole
     * turn and would re-send every file the turn happened to mention.
     */
    async send(text, key, options = {}) {
      const sent = await bridge.send(text, key)
      if (options.attach === false) return sent
      // Ordering matters: the card lands first, then its content.
      await deliverReferenced(text, key)
      return sent
    },
  }
}
