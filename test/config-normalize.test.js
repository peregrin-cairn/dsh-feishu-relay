import test from 'node:test'
import assert from 'node:assert/strict'
import { Config, normalizeSettings } from '../src/config.js'

test('空配置补齐默认值', () => {
  const s = normalizeSettings({})
  assert.equal(s.backgroundChars, 200)
  assert.equal(s.approvalArgsChars, 800)
  assert.equal(s.webNoticeLimit, 200)
  assert.equal(s.attachMaxFiles, 3)
  assert.equal(s.bridgeUnwatched, true)
  assert.deepEqual(s.safeCommands, [])
})

test('显式 0 不被默认值覆盖', () => {
  const s = normalizeSettings({ attachMaxFiles: 0, attachMaxFileBytes: 0, notifyDedupeMs: 0, backgroundChars: 0 })
  assert.equal(s.attachMaxFiles, 0)
  assert.equal(s.attachMaxFileBytes, 0)
  assert.equal(s.notifyDedupeMs, 0)
  assert.equal(s.backgroundChars, 0)
})

test('未知旧字段保留，死字段不在 schema 中', () => {
  const s = normalizeSettings({ summaryChars: 3000, custom: 1 })
  assert.equal(s.summaryChars, 3000)
  assert.equal(s.custom, 1)
  const defaults = normalizeSettings({})
  assert.equal('summaryChars' in defaults, false)
  assert.equal('newSessionPreset' in defaults, false)
  assert.equal('attachExcerptChars' in defaults, false)
})

test('schema 声明的默认值与 normalizeSettings 完全一致', () => {
  const defaults = normalizeSettings({})
  for (const [key, node] of Object.entries(Config.dict)) {
    if (node.type === 'string') assert.equal(defaults[key], '', key)
    else if (node.type === 'array') assert.deepEqual(defaults[key], [], key)
    else assert.deepEqual(defaults[key], node.meta.default, key)
  }
})

test('volatile 字段输出为实时读取的属性，值变化后立即反映', () => {
  let backgroundChars = 200
  const held = { get: () => backgroundChars }
  const settings = normalizeSettings({ backgroundChars: held, approvalArgsChars: { get: () => 900 }, custom: 7 })
  assert.equal(settings.backgroundChars, 200)
  assert.equal(settings.approvalArgsChars, 900)
  backgroundChars = 350
  assert.equal(settings.backgroundChars, 350)
  assert.equal(settings.custom, 7)
  assert.ok(Object.keys(settings).includes('backgroundChars'))
})

test('volatile 引用取不到值或为空值时仍回落到默认值', () => {
  const settings = normalizeSettings({
    approvalTimeoutMs: { get: () => undefined },
    summaryMode: { get: () => null },
    docSectionChars: { get: () => 0 },
  })
  assert.equal(settings.approvalTimeoutMs, 600000)
  assert.equal(settings.summaryMode, 'auto')
  assert.equal(settings.docSectionChars, 0)
})
