import { findWorkspaceFiles } from './attachments.js'
import { relayKey } from './keys.js'

/**
 * Follows up every outgoing card with the content it references.
 *
 * A card that says "先读 docs/…md 再决定" is useless on a phone: the path is not
 * tappable. Files this workspace can reach and send are attached; anything too
 * large or out of reach is simply skipped.
 */
export function withContent(bridge, {
  cwd,
  logger,
  attach = true,
  maxFiles = 3,
  maxFileBytes = 2 * 1024 * 1024,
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
    }
  }

  return {
    get ready() { return bridge.ready },
    isReady() { return bridge.isReady() },
    cardsUsable() { return typeof bridge.cardsUsable === 'function' ? bridge.cardsUsable() : undefined },
    start() { bridge.start() },
    restart() { return bridge.restart?.() },
    stop() { bridge.stop() },
    reply(messageId, text, key) { return bridge.reply(messageId, text, key) },
    sendFile(relativePath, key) { return bridge.sendFile(relativePath, key) },
    sendMarkdown(text, key) {
      if (typeof bridge.sendMarkdown !== 'function') return bridge.send(text, key)
      return bridge.sendMarkdown(text, key)
    },
    /**
     * Sends an interactive card and still attaches workspace files referenced by
     * its readable text (`options.text`), matching the plain-text card path.
     */
    async sendCard(card, key, options = {}) {
      if (typeof bridge.sendCard !== 'function') return undefined
      const sent = await bridge.sendCard(card, key)
      if (options.attach === false) return sent
      if (typeof options.text === 'string' && options.text !== '') {
        await deliverReferenced(options.text, key)
      }
      return sent
    },
    updateCard(token, card) {
      if (typeof bridge.updateCard !== 'function') return Promise.resolve(undefined)
      return bridge.updateCard(token, card)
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
