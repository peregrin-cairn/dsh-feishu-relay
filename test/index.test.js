/**
 * Guards on `index.json`, the market index that makes one-click upgrades possible.
 *
 * The index is only read by DSH, so a malformed one fails silently: the plugin
 * simply never shows an Update button. The rules below are copied from the format's
 * validator (`plugin-market-index/src/index.ts` in the DSH checkout), because getting
 * any of them wrong produces exactly that silence.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  compareSemver, indexMismatch, parseSemver, pinnedManifestMismatch, readManifestAtCommit, upsertVersion,
} from '../scripts/make-index.mjs'

const index = JSON.parse(readFileSync(new URL('../index.json', import.meta.url), 'utf8'))
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const plugin = index.plugins?.[0]

test('the index is format 1 and every localized text carries en', () => {
  assert.equal(index.format, 1)
  assert.equal(typeof index.title.en, 'string')
  assert.equal(typeof plugin.title.en, 'string')
  assert.equal(typeof plugin.description.en, 'string')
})

test('the index lists this package under its manifest name', () => {
  assert.equal(plugin.name, manifest.name)
  assert.equal(index.plugins.length, 1)
})

test('every version pins a lowercase 40-hex commit on a canonical https repository URL', () => {
  for (const version of plugin.versions) {
    assert.match(version.source.commit, /^[0-9a-f]{40}$/, version.version)
    assert.equal(version.source.type, 'git')
    const url = new URL(version.source.url)
    assert.equal(url.protocol, 'https:')
    assert.equal(url.href, version.source.url, 'must be canonical')
    assert.ok(url.pathname.split('/').filter(Boolean).length >= 2, 'must name a repository')
    assert.ok(!/\.tgz$/.test(url.pathname))
  }
})

test('every publishTimestamp is integer Unix seconds', () => {
  for (const version of plugin.versions) {
    assert.ok(Number.isInteger(version.publishTimestamp), version.version)
    assert.ok(version.publishTimestamp > 0 && version.publishTimestamp < 1e11)
  }
})

test('versions are non-empty, unique and sorted by descending precedence', () => {
  assert.ok(plugin.versions.length > 0)
  const names = plugin.versions.map((version) => version.version)
  assert.equal(new Set(names).size, names.length)
  for (let position = 1; position < names.length; position += 1) {
    assert.ok(compareSemver(names[position - 1], names[position]) > 0, `${names[position - 1]} must precede ${names[position]}`)
  }
})

test('the newest indexed version is the manifest version', () => {
  // A release that forgets to refresh the index ships a plugin nobody is offered.
  assert.equal(plugin.versions[0].version, manifest.version)
})

test('the declared category is declared by the index itself', () => {
  assert.ok(Object.hasOwn(index.metadata.categories, plugin.metadata.category))
})

test('the icon is an absolute https URL', () => {
  // A relative icon is rejected outright by a git-sourced index.
  assert.ok(plugin.icon.startsWith('https://'), plugin.icon)
})

test('the index pin matches what indexMismatch expects', () => {
  const newest = plugin.versions[0]
  assert.equal(indexMismatch(index, { name: manifest.name, version: newest.version, commit: newest.source.commit }), undefined)
  assert.match(indexMismatch(index, { name: manifest.name, version: newest.version, commit: 'b'.repeat(40) }), /pins/)
  assert.match(indexMismatch(index, { name: manifest.name, version: '99.0.0', commit: 'b'.repeat(40) }), /does not list version/)
})

test('upsertVersion replaces by version instead of appending', () => {
  const entry = { version: '0.1.0', publishTimestamp: 1, engines: {}, source: { type: 'git', url: 'https://github.com/a/b', commit: 'a'.repeat(40) } }
  const once = upsertVersion(plugin, entry)
  const twice = upsertVersion(once, entry)
  assert.equal(once.versions.filter((version) => version.version === '0.1.0').length, 1)
  assert.equal(twice.versions.length, once.versions.length)
})

test('upsertVersion sorts a new release above the older ones', () => {
  const entry = { version: '9.9.9', publishTimestamp: 1, engines: {}, source: { type: 'git', url: 'https://github.com/a/b', commit: 'a'.repeat(40) } }
  assert.equal(upsertVersion(plugin, entry).versions[0].version, '9.9.9')
})

test('upsertVersion refuses a branch name, a non-integer timestamp and bad SemVer', () => {
  const base = { version: '1.0.0', publishTimestamp: 1, engines: {}, source: { type: 'git', url: 'https://github.com/a/b', commit: 'a'.repeat(40) } }
  assert.throws(() => upsertVersion(plugin, { ...base, source: { ...base.source, commit: 'main' } }), /40-hex/)
  assert.throws(() => upsertVersion(plugin, { ...base, publishTimestamp: 1.5 }), /integer/)
  assert.throws(() => upsertVersion(plugin, { ...base, version: 'v1' }), /SemVer/)
})

test('SemVer precedence ranks a release above its prereleases', () => {
  assert.ok(compareSemver('0.2.0', '0.2.0-rc.1') > 0)
  assert.ok(compareSemver('0.2.0-rc.2', '0.2.0-rc.1') > 0)
  assert.ok(compareSemver('1.0.0-alpha', '1.0.0-alpha.1') < 0)
  assert.ok(compareSemver('1.0.1', '1.0.0') > 0)
  assert.equal(parseSemver('0.1.0')?.major, 0)
})

test('the script really runs when invoked directly', () => {
  // Its direct-invocation guard once compared against a hand-built `file:///` URL,
  // which never matches on POSIX: the release job exited 0 having written nothing.
  // A wrong commit must produce exit 1, so a silent no-op fails here.
  const script = new URL('../scripts/make-index.mjs', import.meta.url)
  const wrong = spawnSync(process.execPath, [fileURLToPath(script), '--check', '--commit', 'b'.repeat(40)], { encoding: 'utf8' })
  assert.notEqual(wrong.status, 0, 'a mismatched commit must fail, not exit silently')
  assert.match(`${wrong.stdout}${wrong.stderr}`, /未就绪/)
})

test('a matching pin reports nothing', () => {
  const clean = pinnedManifestMismatch({
    version: '0.1.0',
    engines: { dsh: '^0.2.3-alpha.4' },
    manifest: { version: '0.1.0', engines: { dsh: '^0.2.3-alpha.4' } },
  })
  assert.equal(clean, undefined)
})

test('a pin that predates the version bump is reported, naming both versions', () => {
  // This is the real failure: the index named the parent commit, whose manifest still
  // said 0.3.0, so installing that release replaced the plugin with code declaring a
  // version it cannot run on.
  const problem = pinnedManifestMismatch({
    version: '0.1.0',
    engines: { dsh: '^0.2.3-alpha.4' },
    manifest: { version: '0.3.0', engines: { dsh: '^0.2.2-rc.3' } },
  })
  assert.match(problem, /0\.3\.0/)
  assert.match(problem, /0\.1\.0/)
  assert.match(problem, /\^0\.2\.2-rc\.3/)
})

test('an unreachable commit is reported rather than assumed fine', () => {
  assert.match(pinnedManifestMismatch({ version: '0.1.0', engines: {}, manifest: undefined }), /读取/)
})

test('the manifest of a real commit is read from git, and an unknown one yields nothing', () => {
  const repo = mkdtempSync(join(tmpdir(), 'relay-git-'))
  try {
    const run = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
    run(['init', '-q', '-b', 'main'])
    run(['config', 'user.email', 'example@example.com'])
    run(['config', 'user.name', 'example'])
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'x', version: '0.1.0', engines: { dsh: '^0.2.3-alpha.4' } }))
    run(['add', '-A'])
    run(['commit', '-q', '-m', 'first'])
    const head = run(['rev-parse', 'HEAD']).stdout.trim()

    const found = readManifestAtCommit(head, { cwd: repo })
    assert.equal(found.version, '0.1.0')
    assert.equal(found.engines.dsh, '^0.2.3-alpha.4')

    assert.equal(readManifestAtCommit('c'.repeat(40), { cwd: repo }), undefined)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('writing an entry whose pin carries another version fails and leaves the file alone', () => {
  // The generator must refuse, because the mistake is invisible until after a push.
  const script = new URL('../scripts/make-index.mjs', import.meta.url)
  const before = readFileSync(new URL('../index.json', import.meta.url), 'utf8')
  const head = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8',
  }).stdout.trim()
  const run = spawnSync(process.execPath, [fileURLToPath(script), '--commit', head, '--version', '9.9.9', '--write'], { encoding: 'utf8' })
  assert.equal(run.status, 1, 'a mismatched pin must be refused')
  assert.match(`${run.stdout}${run.stderr}`, /9\.9\.9/)
  assert.equal(readFileSync(new URL('../index.json', import.meta.url), 'utf8'), before, 'index.json stays untouched')
})
