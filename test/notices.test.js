import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNoticeCenter } from '../src/notice-center.js'

function center(options = {}) {
  let clock = 1_000
  const instance = createNoticeCenter({ now: () => clock, ...options })
  return { instance, tick: (ms = 1_000) => { clock += ms; return clock } }
}

test('push assigns a monotonically increasing rev', () => {
  const { instance } = center()
  const first = instance.push({ kind: 'question', sessionId: 's1', preview: 'q1' })
  const second = instance.push({ kind: 'notify', sessionId: 's1', preview: 'n1' })
  assert.equal(first.rev, 1)
  assert.equal(second.rev, 2)
  assert.equal(instance.rev, 2)
})

test('snapshot returns copies, not live records', () => {
  const { instance } = center()
  instance.push({ kind: 'approval', sessionId: 's1' })
  const snap = instance.snapshot()
  snap.notices[0].state = 'done'
  assert.equal(instance.snapshot().notices[0].state, 'pending')
})

test('the buffer drops the oldest record past its capacity', () => {
  const { instance } = center({ limit: 3 })
  for (let index = 0; index < 5; index += 1) instance.push({ kind: 'notify', sessionId: 's1', preview: `n${index}` })
  const notices = instance.snapshot().notices
  assert.equal(notices.length, 3)
  assert.deepEqual(notices.map(item => item.preview), ['n2', 'n3', 'n4'])
  assert.equal(instance.rev, 5)
})

test('a busy session cannot push another session out of the buffer', () => {
  const { instance } = center({ limit: 3 })
  instance.push({ kind: 'notify', sessionId: 'quiet', preview: 'q0' })
  for (let index = 0; index < 5; index += 1) instance.push({ kind: 'notify', sessionId: 'busy', preview: `b${index}` })
  const notices = instance.snapshot().notices
  // The panel filters by session, so a shared FIFO would empty the quiet one's
  // history as soon as a second session started working.
  assert.deepEqual(notices.filter(item => item.sessionId === 'quiet').map(item => item.preview), ['q0'])
  assert.deepEqual(notices.filter(item => item.sessionId === 'busy').map(item => item.preview), ['b2', 'b3', 'b4'])
})

test('many sessions stay under a global ceiling', () => {
  const { instance } = center({ limit: 2 })
  for (let index = 0; index < 20; index += 1) {
    instance.push({ kind: 'notify', sessionId: `s${index}`, preview: `p${index}a` })
    instance.push({ kind: 'notify', sessionId: `s${index}`, preview: `p${index}b` })
  }
  // Per-session capacity alone would grow without bound in a long-lived process.
  assert.ok(instance.snapshot().notices.length <= 8, String(instance.snapshot().notices.length))
})

test('complete moves one id or a whole batch to a terminal state', () => {
  const { instance } = center()
  instance.push({ id: 'q1:a', kind: 'question', sessionId: 's1' })
  instance.push({ id: 'q1:b', kind: 'question', sessionId: 's1' })
  instance.push({ id: 'q2', kind: 'question', sessionId: 's1' })

  assert.equal(instance.complete('q1:a', 'done'), 1)
  assert.equal(instance.complete(['q1:b', 'q2'], 'failed'), 2)
  assert.deepEqual(instance.snapshot().notices.map(item => item.state), ['done', 'failed', 'failed'])
})

test('complete ignores unknown ids and unknown states', () => {
  const { instance } = center()
  instance.push({ id: 'x', kind: 'approval', sessionId: 's1' })
  assert.equal(instance.complete('missing', 'done'), 0)
  instance.complete('x', 'nonsense')
  assert.equal(instance.snapshot().notices[0].state, 'done')
})

test('sweep expires only stale pending records', () => {
  const { instance, tick } = center()
  instance.push({ id: 'old', kind: 'approval', sessionId: 's1' })
  tick(60_000)
  instance.push({ id: 'new', kind: 'approval', sessionId: 's1' })
  tick(60_000)
  assert.equal(instance.sweep(90_000), 1)
  const states = Object.fromEntries(instance.snapshot().notices.map(item => [item.id, item.state]))
  assert.deepEqual(states, { old: 'expired', new: 'pending' })
})

test('long titles and previews are clipped', () => {
  const { instance } = center()
  const notice = instance.push({ kind: 'notify', sessionId: 's1', title: 't'.repeat(200), preview: 'p'.repeat(500) })
  assert.ok(notice.title.length <= 40)
  assert.ok(notice.preview.length <= 120)
})

test('restore rebuilds only entries the store still marks pending, as expired', () => {
  const { instance } = center()
  instance.restore({
    'a:1': { state: 'pending', kind: 'approval', sessionId: 's1', at: 500 },
    'a:2': { state: 'answered', kind: 'approval', sessionId: 's1', at: 600 },
    'nf:3': { state: 'done', kind: 'notify', sessionId: 's2', at: 700 },
  })
  const notices = instance.snapshot().notices
  assert.equal(notices.length, 1)
  assert.equal(notices[0].id, 'a:1')
  // The waiter lived in the previous process, so these can never be answered.
  assert.equal(notices[0].state, 'expired')
  assert.equal(notices[0].requestId, 'a:1')
})

test('restore skips pending entries older than the given max age', () => {
  const { instance, tick } = center()
  const now = tick(3_600_000)
  instance.restore({
    fresh: { state: 'pending', kind: 'approval', sessionId: 's1', at: now - 60_000 },
    stale: { state: 'pending', kind: 'approval', sessionId: 's1', at: now - 2_000_000 },
    undated: { state: 'pending', kind: 'question', sessionId: 's1' },
  }, 900_000)
  assert.deepEqual(instance.snapshot().notices.map(item => item.id), ['fresh', 'undated'])
})

test('restore does not duplicate a request the buffer already carries', () => {
  const { instance } = center()
  // A question notice id carries a per-question suffix, so dedupe must key on
  // the request id rather than on the notice id.
  const first = instance.push({ id: 'q1:opt-a', requestId: 'q1', kind: 'question', sessionId: 's1' })
  instance.restore({ q1: { state: 'pending', kind: 'question', sessionId: 's1', at: Date.now() } })
  const notices = instance.snapshot().notices
  assert.equal(notices.length, 1)
  assert.equal(notices[0].rev, first.rev)
})
