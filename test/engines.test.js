/**
 * The `engines.dsh` range, checked against how DSH actually evaluates it.
 *
 * DSH calls `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`
 * (`app-boot/src/plugin-compatibility.ts`). Two consequences decide this range and
 * are easy to get wrong:
 *
 * 1. A caret on a `0.x` version ends at the next minor: `^0.2.3` expands to
 *    `>=0.2.3 <0.3.0-0`, so the next minor's prereleases are excluded — which is the
 *    intent, but it also means a plain `^0.2.3` **rejects** `0.2.3-alpha.4`, because a
 *    prerelease sorts below its release.
 * 2. `includePrerelease` stops prereleases being dropped for their version tuple, so
 *    `^0.2.3-alpha.3` accepts every `0.2.x` prerelease at or above `0.2.3-alpha.3`.
 *
 * The first 0.2.3 host the plugin works on is `0.2.3-alpha.3`, so that is the low
 * bound: minimum that prerelease, the whole 0.2 line above it, nothing from 0.3.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compareSemver } from '../scripts/make-index.mjs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const range = manifest.engines?.dsh

/**
 * Evaluates a caret range the way `includePrerelease` makes semver behave: the low
 * bound is the caret base itself (a prerelease base keeps its own precedence) and the
 * high bound excludes the next minor's prereleases.
 */
function caretSatisfies(version, caret) {
  const match = /^\^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(caret).trim())
  assert.ok(match, `unsupported range in this check: ${caret}`)
  const [, major, minor, patch, prerelease] = match
  const low = `${major}.${minor}.${patch}${prerelease === undefined ? '' : `-${prerelease}`}`
  const high = `${major}.${Number(minor) + 1}.0-0`
  return compareSemver(version, low) >= 0 && compareSemver(version, high) < 0
}

test('the range starts at the first compatible 0.2.3 host', () => {
  assert.equal(range, '^0.2.3-alpha.3')
})

test('0.2.3 and every later 0.2 release are accepted', () => {
  for (const version of ['0.2.3', '0.2.4', '0.2.9', '0.2.99']) {
    assert.equal(caretSatisfies(version, range), true, version)
  }
})

test('prereleases at or above the minimum are accepted, including the one now running', () => {
  for (const version of ['0.2.3-alpha.3', '0.2.3-alpha.4', '0.2.3-rc.1', '0.2.4-alpha.1']) {
    assert.equal(caretSatisfies(version, range), true, version)
  }
})

test('anything below the minimum is refused', () => {
  for (const version of ['0.1.9', '0.2.2', '0.2.2-rc.3', '0.2.3-alpha.1', '0.2.3-alpha.2']) {
    assert.equal(caretSatisfies(version, range), false, version)
  }
})

test('0.3 is refused, prerelease or not', () => {
  // The plugin is built against the 0.2 host API; a 0.3 host needs an explicit bump.
  for (const version of ['0.3.0-alpha.1', '0.3.0', '0.4.0']) {
    assert.equal(caretSatisfies(version, range), false, version)
  }
})

test('a plain ^0.2.3 would refuse the running prerelease', () => {
  // Pinned so the tempting simplification is recognised as a breakage.
  assert.equal(caretSatisfies('0.2.3-alpha.4', '^0.2.3'), false)
  assert.equal(caretSatisfies('0.2.3-alpha.4', '^0.2.3-alpha.3'), true)
})
