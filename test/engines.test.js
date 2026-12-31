/**
 * The `engines.dsh` range, checked against how DSH actually evaluates it.
 *
 * DSH calls `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`
 * (`app-boot/src/plugin-compatibility.ts`). Three consequences decide this range and
 * are easy to get wrong:
 *
 * 1. A caret on a `0.x` version ends at the next minor: `^0.3.0` expands to
 *    `>=0.3.0 <0.4.0-0`, and a plain `^0.3.0` therefore **rejects** `0.3.0-rc.1`,
 *    because a prerelease sorts below its release.
 * 2. `includePrerelease` stops prereleases being dropped for their version tuple, but
 *    it does **not** bound them: under `<0.5.0`, the prerelease `0.5.0-alpha.1` sorts
 *    *below* `0.5.0` and is accepted. The upper bound has to be `0.5.0-0`, the lowest
 *    possible `0.5.0` prerelease, to exclude that whole line.
 * 3. A caret cannot express this range at all: one caret must span two minors
 *    (`0.2` through `0.4`), which no `^` covers.
 *
 * So the range is written explicitly: `>=0.2.3-alpha.3 <0.5.0-0`.
 *
 * Why the low bound stays `0.2.3-alpha.3`: that is the first 0.2.3 host the plugin
 * works on, and the host API surfaces this plugin uses are unchanged across the 0.2.3,
 * 0.3 and 0.4 lines — `typertGateway.hasLiveClient()`, `sessionController`
 * (`list`/`events`/`projections`/`prompt`/`cancel`), `webServer.register`,
 * `agentDefaultModel.currentSelection()`, `ctx.agents.get()`, the
 * `user-questions/request` and `approval/request` waterfalls, the
 * `api-session/status` and `api-session/error` events, and the
 * `conversation.composer.dock` / `shell.overlay` client slots. Verified against the
 * 0.2.3-alpha.4, 0.3.0-alpha.1 and the 0.3→0.4.1 upgrade guides and by inspecting
 * the running 0.4.1-alpha.1 host, so one range legitimately covers all three.
 *
 * The expected accept/reject table below was cross-checked against real `semver`
 * with `includePrerelease: true`; the local evaluator only implements the two
 * operators this range uses, so it stays dependency-free.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compareSemver } from '../scripts/make-index.mjs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const range = manifest.engines?.dsh

/** Evaluates the `>=LOW <HIGH` form this range uses, with SemVer precedence. */
function rangeSatisfies(version, expression = range) {
  const match = /^>=(\S+)\s+<(\S+)$/.exec(String(expression).trim())
  assert.ok(match, `unsupported range in this check: ${expression}`)
  return compareSemver(version, match[1]) >= 0 && compareSemver(version, match[2]) < 0
}

test('the range spans the 0.2.3 through 0.4 lines and stops before 0.5', () => {
  assert.equal(range, '>=0.2.3-alpha.3 <0.5.0-0')
})

test('all three host lines are accepted, release or prerelease', () => {
  for (const version of [
    '0.2.3-alpha.3', '0.2.3-alpha.4', '0.2.3-rc.1', '0.2.3', '0.2.9',
    '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0', '0.3.1', '0.3.99',
    '0.4.0-alpha.1', '0.4.0-rc.2', '0.4.0', '0.4.1-alpha.1', '0.4.1', '0.4.99',
  ]) {
    assert.equal(rangeSatisfies(version), true, version)
  }
})

test('the running host is accepted', () => {
  // Whatever this checkout runs must be inside the range it declares.
  assert.equal(rangeSatisfies('0.4.1-alpha.1'), true)
})

test('anything below the 0.2.3 floor is refused', () => {
  for (const version of ['0.1.9', '0.2.2', '0.2.2-rc.3', '0.2.3-alpha.1', '0.2.3-alpha.2']) {
    assert.equal(rangeSatisfies(version), false, version)
  }
})

test('the whole 0.5 line is refused, prerelease or not', () => {
  for (const version of ['0.5.0-0', '0.5.0-alpha.1', '0.5.0-rc.1', '0.5.0', '0.5.1', '1.0.0']) {
    assert.equal(rangeSatisfies(version), false, version)
  }
})

test('a plain <0.5.0 upper bound would let 0.5.0 prereleases through', () => {
  // Pinned because it is the subtle half of the range: `includePrerelease` keeps
  // prereleases eligible, and 0.5.0-alpha.1 sorts below 0.5.0.
  assert.equal(rangeSatisfies('0.5.0-alpha.1', '>=0.2.3-alpha.3 <0.5.0'), true)
  assert.equal(rangeSatisfies('0.5.0-alpha.1', '>=0.2.3-alpha.3 <0.5.0-0'), false)
})

test('a caret could not express this range', () => {
  // One caret spans one minor line only, which is why the explicit form is required.
  const caret = /^\^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/
  assert.equal(caret.test(range), false)
})
