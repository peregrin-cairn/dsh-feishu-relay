/**
 * Session-scoped documents: one per conversation, rolling when it gets long.
 *
 * A document per session per day turned into about three documents a day (four
 * sessions in one and a half days), which is roughly ninety a month. One document per
 * session keeps the total tied to the number of conversations instead of to the
 * calendar, and it removes the cross-session write contention a shared daily document
 * would need a lock for.
 *
 * Because such a document outlives a day, every section heading has to carry its date;
 * `## 15:30:42` alone is ambiguous the moment yesterday and today share a document.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { clockOfSection, localStamp, sessionDocTitle, shouldRoll } from '../src/docs.js'

test('the title names the session, not the day', () => {
  assert.equal(
    sessionDocTitle({ sessionTitle: 'start-mate@0.4', shortId: 'a87557d8' }),
    'DSH 值守 · start-mate@0.4 · a87557d8',
  )
})

test('a rolled document gets a part number, and the first part carries none', () => {
  assert.equal(sessionDocTitle({ sessionTitle: 'k', shortId: 'a87557d8', part: 1 }), 'DSH 值守 · k · a87557d8')
  assert.equal(sessionDocTitle({ sessionTitle: 'k', shortId: 'a87557d8', part: 2 }), 'DSH 值守 · k · a87557d8 2')
})

test('two sessions with the same name do not share a document', () => {
  // Both are called "default-workspace"; only the id suffix tells them apart.
  const one = sessionDocTitle({ sessionTitle: 'default-workspace', shortId: 'aaaaaaaa' })
  const two = sessionDocTitle({ sessionTitle: 'default-workspace', shortId: 'bbbbbbbb' })
  assert.notEqual(one, two)
})

test('a very long session title still leaves the id visible', () => {
  const title = sessionDocTitle({ sessionTitle: 'x'.repeat(200), shortId: 'a87557d8' })
  assert.ok(title.length <= 80, title)
  assert.match(title, /· a87557d8$/)
})

test('a section heading carries the date', () => {
  assert.equal(localStamp(new Date(2026, 11, 8, 15, 30, 42)), '2026-12-08 15:30:42')
})

test('a dated heading is still readable as a section clock', () => {
  assert.equal(clockOfSection('## 2026-12-08 15:30:42\n\n正文'), '2026-12-08 15:30:42')
  // Old documents keep their bare clock, so reading them still works.
  assert.equal(clockOfSection('## 15:30:42\n\n正文'), '15:30:42')
  assert.equal(clockOfSection('## 不是时间\n\n正文'), '')
})

test('a document is rolled once it holds the section budget', () => {
  assert.equal(shouldRoll(0, 200), false)
  assert.equal(shouldRoll(199, 200), false)
  assert.equal(shouldRoll(200, 200), true)
  assert.equal(shouldRoll(201, 200), true)
})

test('a zero or missing budget never rolls', () => {
  // The document grows instead; rolling to infinity would create a document per turn.
  assert.equal(shouldRoll(10_000, 0), false)
  assert.equal(shouldRoll(10_000, undefined), false)
})
