import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFileLogger } from '../src/file-logger.js'

test('日志器写入文件并在超过阈值时轮转', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-log-'))
  try {
    const logger = createFileLogger({}, dir)
    logger.info('first line')
    assert.match(readFileSync(join(dir, 'relay.log'), 'utf8'), /first line/)
    // Pre-fill past the 1 MB threshold; the next write rotates to relay.log.1.
    writeFileSync(join(dir, 'relay.log'), 'x'.repeat(1_000_001))
    const rotating = createFileLogger({}, dir)
    rotating.warn('after rotate')
    assert.equal(readFileSync(join(dir, 'relay.log.1'), 'utf8').length, 1_000_001)
    assert.match(readFileSync(join(dir, 'relay.log'), 'utf8'), /after rotate/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
