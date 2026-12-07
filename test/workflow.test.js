/**
 * Guards the release workflow.
 *
 * It was deleted once while the repository was re-initialised, and nothing noticed:
 * the next tag would have published no index, and DSH would simply never offer an
 * update. These checks pin the parts that make a release publish itself.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const path = fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url))
const workflow = existsSync(path) ? readFileSync(path, 'utf8') : ''

test('the release workflow exists', () => {
  assert.equal(existsSync(path), true, 'a missing workflow means tags publish nothing')
})

test('it runs for version tags', () => {
  assert.match(workflow, /tags:\s*\['v\*'\]/)
})

test('it pins the tagged commit, not the branch head', () => {
  // The index must name the commit the tag points at: that commit carries the
  // version and engines the release claims.
  assert.match(workflow, /COMMIT:\s*\$\{\{\s*github\.sha\s*\}\}/)
  assert.match(workflow, /make-index\.mjs --commit "\$COMMIT" --version "\$\{TAG#v\}" --write/)
})

test('it verifies the release before publishing it', () => {
  const publishAt = workflow.indexOf('make-index.mjs --commit "$COMMIT"')
  const testAt = workflow.indexOf('node --test')
  assert.ok(publishAt >= 0 && testAt > publishAt, 'the tests run after the index rewrite')
})

test('it commits the rewritten index back to main', () => {
  assert.match(workflow, /git push origin HEAD:main/)
})

test('it refuses a run that changed nothing', () => {
  // A no-op run would report success while the index still named an older commit.
  assert.match(workflow, /git diff --cached --quiet[\s\S]{0,200}exit 1/)
})
