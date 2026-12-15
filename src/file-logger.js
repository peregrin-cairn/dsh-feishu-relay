import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { localClock, localDate } from './docs.js'

const ROTATE_BYTES = 1_000_000

/**
 * File logger that survives failures and avoids syscalls on every line.
 *
 * Directory creation and the starting size are checked once; subsequent lines
 * append and track their own byte count until the 1 MB rotation threshold.
 */
export function createFileLogger(base, dir) {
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
      if (size !== undefined && size > ROTATE_BYTES) {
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
