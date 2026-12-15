/**
 * Guards on the shipped browser bundle.
 *
 * `client.js` is not imported by the tests: it registers itself into
 * `window.__ModuleLoader__` and draws React into host slots. Two of its facts are
 * still worth pinning down, because both fail silently in the browser:
 *
 * - the module id must equal the package name, or the host never attaches the
 *   bundle to its Loader row and the status bar simply does not appear;
 * - the traffic panel must not fall back to a ten-row window, which was invisible
 *   until someone counted the rows and asked why so few were kept.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('the bundle syntax is valid', () => {
  // Compiles the file without executing it, so `window` need not exist.
  assert.doesNotThrow(() => new Function(source))
})

test('the client module id equals the package name', () => {
  const match = source.match(/__ModuleLoader__\.load\(\{\s*\n\s*id:\s*'([^']+)'/)
  assert.ok(match !== null, 'no module id found')
  // Renaming the package without renaming this id leaves the web half unattached.
  assert.equal(match[1], manifest.name)
})

test('the traffic panel is not capped at ten rows', () => {
  assert.ok(!/slice\(-10\)/.test(source))
  const declared = source.match(/PANEL_ROWS\s*=\s*(\d+)/)
  assert.ok(declared !== null, 'PANEL_ROWS is not declared')
  assert.ok(Number(declared[1]) > 10, declared[1])
})

test('the panel keeps the reader place while rows are prepended', () => {
  // Without this, every new notice shifts the history under an open panel.
  assert.ok(/fromEnd/.test(source))
  assert.ok(/node\.scrollTop = node\.scrollHeight - node\.clientHeight - fromEnd\.current/.test(source))
})

test('the client keeps server-provided poll/toast settings and guards polling', () => {
  assert.match(source, /webPollMs:\s*Number\(body\?\.webPollMs\)/)
  assert.match(source, /webToastMs:\s*Number\(body\?\.webToastMs\)/)
  assert.match(source, /AbortController/)
  assert.match(source, /if \(active !== null\) return active/)
})

test('client toggle forces a fresh poll and panel scroll does not close itself', () => {
  assert.match(source, /refresh\(\{\s*force:\s*true\s*\}\)/)
  assert.match(source, /closest\('\[data-dfr-panel\]'\)/)
  assert.match(source, /actionError/)
  assert.match(source, /data\.loaded/)
})
