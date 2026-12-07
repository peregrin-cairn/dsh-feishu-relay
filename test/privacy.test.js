/**
 * No real Feishu identifiers or personal names in the shipped repository.
 *
 * This plugin is developed against one person's live account, and its tests need
 * realistic-looking output to be meaningful — which is exactly how a real open id or
 * display name ends up in a public commit. Feishu identifiers are long lowercase hex
 * runs, so a fixture that uses a word (`ou_example`) cannot be mistaken for one.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SKIP = new Set(['node_modules', '.git'])
const TEXT = /\.(?:js|mjs|json|yml|yaml|md|svg|txt)$/

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return []
    const full = join(dir, name)
    return statSync(full).isDirectory() ? walk(full) : [full]
  })
}

/**
 * A Feishu chat, user, or app id: a prefix followed by a long hex run.
 *
 * Declared without `g` so assertions stay stateless; the scan builds its own global
 * copy, because a stateful pattern silently skips lines between calls.
 */
const REAL_ID = /\b(?:ou|oc|on|cli)_[0-9a-f]{16,}\b/i

test('no real Feishu identifier appears in the repository', () => {
  const offenders = []
  const scan = new RegExp(REAL_ID, 'gi')
  for (const file of walk(ROOT)) {
    if (!TEXT.test(file)) continue
    const relative = file.slice(ROOT.length).replace(/^[\\/]/, '')
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      for (const match of line.match(scan) ?? []) {
        offenders.push(`${relative}:${index + 1}: ${match.slice(0, 12)}…`)
      }
    })
  }
  assert.deepEqual(offenders, [], 'replace the identifier with a placeholder such as ou_example')
})

test('the scanner recognises the shape of a real identifier', () => {
  // Guards the guard: a rule that matches nothing would pass this file trivially.
  // Built from a repeated character so this file cannot trip its own rule.
  assert.match(`ou_${'a'.repeat(32)}`, REAL_ID)
  assert.match(`oc_${'0'.repeat(32)}`, REAL_ID)
  assert.doesNotMatch('ou_example', REAL_ID)
  assert.doesNotMatch('ou_short', REAL_ID)
})
