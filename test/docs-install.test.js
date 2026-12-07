/**
 * The installation documents must not send a new user through a DSH restart.
 *
 * Installing a bundle on a live profile recomposes it, so the plugin mounts in the
 * running session and the result reports `application: 'applied'`
 * (`plugin-manager/README.md:56`); a restart is only reported, as
 * `restart-required`, when the profile runs without HMR
 * (`plugin-manager/README.md:60`). A configured index is also live: Discover,
 * Settings and `setIndexes` change `indexes` without remounting the service
 * (`plugin-market/README.md:31`).
 *
 * What does need something is the browser: this plugin has a Client half, so the ring
 * and status bar appear after a page refresh. Telling users to restart DSH instead
 * turns a one-second refresh into a needless detour, and hides the fact that the
 * plugin is already working.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')
const INSTALL_DOCS = ['README.md', 'docs/installation.md', 'docs/configuration.md']

test('no installation document tells the reader to restart DSH', () => {
  // "重启事件通道" and "重启插件" are real behaviours and stay allowed; a whole
  // process restart is the claim being refused.
  for (const name of INSTALL_DOCS) {
    assert.doesNotMatch(read(name), /重启\s*DSH/i, `${name} asks for a DSH restart`)
  }
})

test('the install path says the plugin is already live after installing', () => {
  // `application` is the authoritative answer, so the reader is pointed at it rather
  // than at logs or process lists.
  const text = read('docs/installation.md')
  assert.match(text, /application/)
  assert.match(text, /applied/)
})

test('the browser half is described as a page refresh', () => {
  for (const name of ['README.md', 'docs/installation.md']) {
    assert.match(read(name), /刷新/, `${name} explains how to make the Client half appear`)
  }
})

test('the index can be added from the browser, without editing a file', () => {
  // Discover and Settings write `indexes` themselves, so editing YAML is the fallback.
  for (const name of ['README.md', 'docs/installation.md']) {
    assert.match(read(name), /发现|Discover/, `${name} names the page that adds an index`)
  }
})

test('a restart is mentioned only where DSH itself reports it is required', () => {
  // The wording has to survive: some environments run without HMR.
  const text = read('docs/installation.md')
  assert.match(text, /restart-required/)
})
