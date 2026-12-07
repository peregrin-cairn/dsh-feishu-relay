import test from 'node:test'
import assert from 'node:assert/strict'
import { relayKey, MAX_IDEMPOTENCY_KEY } from '../src/keys.js'

test('幂等键不超过飞书上限', () => {
  const long = `test:session-ba1c1560-114c-4641-ac00-c2b975d60d35:${Date.now()}`
  const key = relayKey('t', long)
  assert.ok(key.length <= MAX_IDEMPOTENCY_KEY)
})

test('不同输入得到不同键', () => {
  assert.notEqual(relayKey('q', 'a'), relayKey('q', 'b'))
})

test('同输入稳定', () => {
  assert.equal(relayKey('q', 'a'), relayKey('q', 'a'))
})
