import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { findWorkspaceFiles, ATTACHMENT_LIMITS } from '../src/attachments.js'

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'relay-attach-'))
  mkdirSync(join(root, 'docs'), { recursive: true })
  writeFileSync(join(root, 'docs', 'plan.md'), '# plan\nstep one\n')
  writeFileSync(join(root, 'big.md'), 'x'.repeat(ATTACHMENT_LIMITS.MAX_FILE_BYTES + 10))
  return root
}

test('finds a backticked workspace path and marks it attachable', () => {
  const root = workspace()
  const found = findWorkspaceFiles('先读 `docs/plan.md` 再决定', root)
  assert.equal(found.length, 1)
  assert.equal(found[0].relative, 'docs/plan.md')
  assert.equal(found[0].attached, true)
})

test('finds a bare path mentioned in prose', () => {
  const root = workspace()
  const found = findWorkspaceFiles('详见 docs/plan.md 的第二节', root)
  assert.deepEqual(found.map(item => item.relative), ['docs/plan.md'])
})

test('rejects paths outside the workspace and missing files', () => {
  const root = workspace()
  assert.deepEqual(findWorkspaceFiles('看 `../secret.md` 和 `/etc/passwd` 和 `docs/nope.md`', root), [])
})

test('files above the size cap are found but not attached', () => {
  const root = workspace()
  const found = findWorkspaceFiles('见 `big.md`', root)
  assert.equal(found.length, 1)
  assert.equal(found[0].attached, false)
})

test('caps the number of referenced files', () => {
  const root = workspace()
  const text = '`docs/plan.md` `big.md` `docs/plan.md` `big.md`'
  assert.ok(findWorkspaceFiles(text, root).length <= ATTACHMENT_LIMITS.MAX_FILES)
})

test('maxFiles 0 disables discovery entirely', () => {
  const root = workspace()
  assert.deepEqual(findWorkspaceFiles('`docs/plan.md`', root, { maxFiles: 0 }), [])
})

test('maxFileBytes 0 keeps the file but never attaches it', () => {
  const root = workspace()
  const found = findWorkspaceFiles('`docs/plan.md`', root, { maxFileBytes: 0 })
  assert.equal(found.length, 1)
  assert.equal(found[0].attached, false)
})

test('a workspace symlink pointing outside is refused', (t) => {
  const root = workspace()
  const outside = mkdtempSync(join(tmpdir(), 'relay-outside-'))
  const secret = join(outside, 'secret.md')
  writeFileSync(secret, 'secret')
  try {
    try {
      symlinkSync(secret, join(root, 'link.md'))
    } catch {
      t.skip('symlink creation is not permitted in this environment')
      return
    }
    assert.deepEqual(findWorkspaceFiles('看 `link.md`', root), [])
  } finally {
    rmSync(outside, { recursive: true, force: true })
  }
})
