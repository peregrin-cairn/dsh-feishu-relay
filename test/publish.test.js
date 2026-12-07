/**
 * Guards the registry route: installing by package name and updating from npm.
 *
 * DSH derives a bundle's newer versions from two places only. A Git-installed copy
 * reads a plugin index; a registry-installed copy reads the registry itself
 * (`plugin-manager/README.md:58` — `update: 'registry'` for a third-party profile
 * dependency saved as a registry spec *under its own name*). Publishing is therefore
 * what makes Update work without an index, and these checks pin what publishing needs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const index = JSON.parse(readFileSync(new URL('../index.json', import.meta.url), 'utf8'))
const workflowPath = fileURLToPath(new URL('../.github/workflows/publish.yml', import.meta.url))
const workflow = existsSync(workflowPath) ? readFileSync(workflowPath, 'utf8') : ''

/** Whether one entry of `files` matches a repository path the bundle needs at runtime. */
function covers(entry, path) {
  if (entry === path) return true
  // A bare directory entry publishes the directory's contents, as npm does.
  if (!entry.includes('*') && path.startsWith(`${entry}/`)) return true
  if (!entry.includes('*')) return false
  const pattern = new RegExp(`^${entry.replace(/[.]/g, '\\.').replace(/\*/g, '[^/]+')}$`)
  return pattern.test(path)
}

const RUNTIME_FILES = [
  'cordis.patch.yml',
  'client.js',
  'icon.svg',
  'src/index.js',
  'locale/en.json',
  'locale/zh.json',
]

test('the package is publishable', () => {
  // `private: true` blocks `npm publish` outright.
  assert.notEqual(manifest.private, true)
})

test('a registry install is saved under the package own name', () => {
  // `update: 'registry'` needs a registry spec under its own name, not an `npm:` alias,
  // and the index has to name the same package for both routes to describe one bundle.
  assert.equal(manifest.name, 'dsh-feishu-relay')
  assert.equal(manifest.name.includes('/'), false, 'a scope would change the name users install by')
  assert.equal(index.plugins?.[0]?.name, manifest.name)
})

test('every file the bundle needs at runtime is published', () => {
  // A published bundle is read from the packed file list, not from the checkout.
  for (const path of RUNTIME_FILES) {
    assert.ok(
      (manifest.files ?? []).some((entry) => covers(entry, path)),
      `${path} is absent from the packed package`,
    )
  }
})

test('the bundle declaration and the patch it names are both published', () => {
  const patch = manifest.dsh?.bundle?.patch
  assert.equal(patch, './cordis.patch.yml')
  assert.ok((manifest.files ?? []).some((entry) => covers(entry, 'cordis.patch.yml')))
})

test('publishing runs on a version tag', () => {
  assert.equal(existsSync(workflowPath), true, 'a missing workflow means npm never receives the release')
  assert.match(workflow, /tags:\s*\['v\*'\]/)
})

test('publishing refuses a tag that does not name the manifest version', () => {
  // npm rejects a duplicate version, so a stale tag would fail late and loudly.
  assert.match(workflow, /package\.json/)
  assert.match(workflow, /::error::/)
})

test('publishing verifies before it publishes', () => {
  const verifyAt = workflow.indexOf('node --test')
  const publishAt = workflow.indexOf('npm publish')
  assert.ok(verifyAt >= 0, 'the tests run in the publishing job')
  assert.ok(publishAt > verifyAt, 'the tests run before `npm publish`')
})

test('publishing skips, rather than fails, while no token is configured', () => {
  // A profile without the secret must still get the Git route's release.
  assert.match(workflow, /NPM_TOKEN/)
  assert.match(workflow, /-z "\$\{NODE_AUTH_TOKEN\}"/)
})
