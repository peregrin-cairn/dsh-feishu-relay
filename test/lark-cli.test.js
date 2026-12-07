import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { executableName, isUsable, resolveLarkCli, resolveManifest } from '../src/lark-cli.js'

/** A fake profile tree with an executable at the documented location. */
function fakeProfile({ withExecutable = true, withPackage = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'relay-cli-'))
  const bin = join(root, 'node_modules', '@larksuite', 'cli', 'bin')
  mkdirSync(bin, { recursive: true })
  if (withPackage) {
    writeFileSync(join(root, 'node_modules', '@larksuite', 'cli', 'package.json'), '{"name":"@larksuite/cli"}')
  }
  const exe = join(bin, executableName())
  if (withExecutable) {
    writeFileSync(exe, 'binary')
    // `isUsable` asks for the executable permission, which a freshly written file
    // does not have on POSIX. Without this the fixture only works on Windows.
    chmodSync(exe, 0o755)
  }
  const anchor = join(root, 'package.json')
  writeFileSync(anchor, '{"name":"dsh-profile-web"}')
  return { root, anchor, exe }
}

const alwaysUsable = () => true

test('explicit larkCli wins over anchors', () => {
  const out = resolveLarkCli({ configured: '/opt/cli/lark-cli', anchors: ['/profiles/web/package.json'], usable: alwaysUsable })
  assert.deepEqual(out, { path: '/opt/cli/lark-cli', source: 'config' })
})

test('an unusable explicit path is reported, never silently replaced', () => {
  const out = resolveLarkCli({
    configured: '/missing/lark-cli',
    anchors: ['/profiles/web/package.json'],
    usable: () => false,
  })
  assert.deepEqual(out, { reason: 'explicit-invalid' })
})

test('blank configured values fall through to detection', () => {
  const out = resolveLarkCli({ configured: '   ', anchors: [], usable: alwaysUsable })
  assert.deepEqual(out, { reason: 'no-profile' })
})

test('no anchors reports no-profile', () => {
  assert.deepEqual(resolveLarkCli({ anchors: [] }), { reason: 'no-profile' })
})

test('resolves the package manifest from the profile anchor', () => {
  const profile = fakeProfile()
  const out = resolveLarkCli({
    anchors: [profile.anchor],
    manifest: resolveManifest,
    usable: isUsable,
  })
  // The source names the winning anchor: several profiles and a checkout can each
  // carry a CLI, and a bare label would hide which one was used.
  assert.equal(out.source, `anchor:${profile.anchor}`)
  assert.equal(out.path, profile.exe)
})

test('a resolvable package without an executable reports not-executable', () => {
  const profile = fakeProfile({ withExecutable: false })
  const out = resolveLarkCli({ anchors: [profile.anchor], manifest: resolveManifest, usable: isUsable })
  assert.deepEqual(out, { reason: 'not-executable' })
})

test('unresolvable packages report no-package', () => {
  const profile = fakeProfile({ withPackage: false, withExecutable: false })
  const out = resolveLarkCli({ anchors: [profile.anchor], manifest: resolveManifest, usable: isUsable })
  assert.deepEqual(out, { reason: 'no-package' })
})

test('a later anchor is used when the first one cannot resolve', () => {
  const profile = fakeProfile()
  const out = resolveLarkCli({
    anchors: ['/nowhere/package.json', profile.anchor],
    manifest: resolveManifest,
    usable: isUsable,
  })
  assert.equal(out.path, profile.exe)
  assert.equal(out.source, `anchor:${profile.anchor}`)
})

test('posix and win32 executable names differ', () => {
  assert.equal(executableName('win32'), 'lark-cli.exe')
  assert.equal(executableName('darwin'), 'lark-cli')
})

test('a manifest that points at a non-package file reports not-executable', () => {
  const profile = fakeProfile()
  const file = join(profile.root, 'not-a-package.json')
  writeFileSync(file, '{}')
  const out = resolveLarkCli({
    anchors: [profile.anchor],
    manifest: () => file,
    usable: isUsable,
  })
  assert.equal(out.reason, 'not-executable')
})

test('relative anchors are ignored', () => {
  assert.deepEqual(resolveLarkCli({ anchors: ['profiles/web/package.json'], usable: alwaysUsable }), { reason: 'no-profile' })
})

test('isUsable rejects missing files, directories and relative paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-usable-'))
  const dir = join(root, 'a-directory')
  mkdirSync(dir)
  assert.equal(isUsable(join(root, 'missing')), false)
  assert.equal(isUsable(dir), false)
  assert.equal(isUsable('relative/path'), false)
  assert.equal(isUsable(''), false)
  const file = join(root, 'file')
  writeFileSync(file, 'x')
  chmodSync(file, 0o755)
  assert.equal(isUsable(file), true)
})

test('isUsable rejects a file without the executable permission', { skip: process.platform === 'win32' }, () => {
  // Windows has no equivalent permission bit, so this can only be asserted on POSIX.
  // It is the case the release workflow hit: a written file is not executable.
  const root = mkdtempSync(join(tmpdir(), 'relay-usable-mode-'))
  const file = join(root, 'not-executable')
  writeFileSync(file, 'x')
  chmodSync(file, 0o644)
  assert.equal(isUsable(file), false)
})
