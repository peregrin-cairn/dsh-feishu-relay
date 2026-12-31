import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSettings } from '../src/config.js'
import { relayTiming } from '../src/timing.js'

function liveTiming(initial) {
  const refs = {}
  for (const [key, value] of Object.entries(initial)) {
    refs[key] = { current: value, get() { return this.current } }
  }
  const settings = normalizeSettings(refs)
  return { settings, set: (key, value) => { refs[key].current = value } }
}

test('超时策略按默认值回退并夹紧非法数值', () => {
  const timing = relayTiming(normalizeSettings({}))
  assert.equal(timing.fallbackDelayMs(), 0)
  assert.equal(timing.nativeHardCapMs(), 1_800_000)
  assert.equal(timing.approvalTimeoutMs(), 600_000)
  assert.equal(timing.sweepAgeMs(), 900_000)

  const { settings } = liveTiming({
    fallbackDelayMs: -5,
    nativeTimeoutMs: 0,
    approvalTimeoutMs: 0,
    maxPendingAgeMs: 1000,
  })
  const fallback = relayTiming(settings)
  assert.equal(fallback.fallbackDelayMs(), 0)
  assert.equal(fallback.nativeHardCapMs(), 1_800_000)
  assert.equal(fallback.approvalTimeoutMs(), 600_000)
  assert.equal(fallback.sweepAgeMs(), 660_000)
})

test('超时策略读取 live 配置，保存后无需重建策略即可生效', () => {
  const { settings, set } = liveTiming({
    fallbackDelayMs: 0,
    nativeTimeoutMs: 1_800_000,
    approvalTimeoutMs: 600_000,
    maxPendingAgeMs: 900_000,
  })
  const timing = relayTiming(settings)

  set('fallbackDelayMs', 15_000)
  assert.equal(timing.fallbackDelayMs(), 15_000)
  set('nativeTimeoutMs', 120_000)
  assert.equal(timing.nativeHardCapMs(), 120_000)
  set('fallbackDelayMs', 200_000)
  assert.equal(timing.nativeHardCapMs(), 200_000)

  set('approvalTimeoutMs', 30_000)
  assert.equal(timing.approvalTimeoutMs(), 30_000)
  assert.equal(timing.sweepAgeMs(), 900_000)
  set('approvalTimeoutMs', 1_200_000)
  assert.equal(timing.sweepAgeMs(), 1_260_000)
})
