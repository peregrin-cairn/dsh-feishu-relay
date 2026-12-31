import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config, normalizeSettings, validateConfig } from '../src/config.js'

test('an empty config validates and keeps unknown keys', () => {
  const result = validateConfig({ custom: 1 })
  assert.deepEqual(result, { value: { custom: 1 } })
})

test('the schema exposes the Standard Schema face Cordis uses', () => {
  assert.equal(Config['~standard'].version, 1)
  const result = Config['~standard'].validate({})
  assert.equal(result.issues, undefined)
  assert.equal(typeof result.value.bridgeUnwatched.get, 'function')
  assert.equal(result.value.bridgeUnwatched.get(), true)
  assert.equal(typeof result.value.approvalTimeoutAction.get, 'function')
  assert.equal(result.value.approvalTimeoutAction.get(), 'reject')
})

test('the schema exposes the native Schemastery marker DSH projects forms from', () => {
  // Without this marker the Plugins page reports the entry as `unsupported` and
  // renders no form, even though ~standard validation would still pass.
  assert.equal(Config[Symbol.for('schemastery')], true)
  assert.equal(typeof Config.type, 'string')
  assert.equal(typeof Config.meta, 'object')
  assert.deepEqual(Config.meta !== null, true)
})

test('every projected field carries the type the form needs', () => {
  const allowed = new Set(['string', 'boolean', 'number', 'array', 'union'])
  for (const [key, node] of Object.entries(Config.dict)) {
    assert.equal(allowed.has(node.type), true, `${key} has unsupported type ${node.type}`)
    assert.equal(typeof node.meta, 'object', `${key} has no meta`)
  }
  // Numbers must carry bounds or the form has no idea what to accept.
  for (const [key, node] of Object.entries(Config.dict)) {
    if (node.type !== 'number') continue
    assert.equal(typeof node.meta.min, 'number', `${key} has no min`)
    assert.equal(typeof node.meta.max, 'number', `${key} has no max`)
  }
})

test('no account field exists: signing in supplies the owner', () => {
  // A settable owner would outlive the account it named; the sign-in is the only
  // source of authority, so there is no field to pin one.
  assert.equal('ownerOpenId' in Config.dict, false)
  assert.equal('chatId' in Config.dict, false)
  assert.notEqual(Config.dict.larkCli.meta.required, true)
})

test('an old profile that still carries the removed ids validates and keeps them', () => {
  // Removing a field must not break the profile patches that already carry it; the
  // plugin warns once that they no longer decide anything.
  const result = validateConfig({ chatId: 'oc_1', ownerOpenId: 'ou_1' })
  assert.equal(result.issues, undefined)
  assert.equal(result.value.ownerOpenId, 'ou_1')
})

test('wrong primitive types are reported with a path', () => {
  const result = validateConfig({ cwd: 42, notifyOnTurnEnd: 'yes' })
  assert.equal(result.value, undefined)
  const paths = result.issues.map(issue => issue.path.join('.'))
  assert.deepEqual(paths.sort(), ['cwd', 'notifyOnTurnEnd'])
})

test('numeric bounds are enforced', () => {
  const low = validateConfig({ approvalTimeoutMs: 10 })
  assert.match(low.issues[0].message, /between/)
  const high = validateConfig({ webNoticeLimit: 10_000 })
  assert.match(high.issues[0].message, /between/)
  assert.deepEqual(validateConfig({ approvalTimeoutMs: 600_000 }), { value: { approvalTimeoutMs: 600_000 } })
})

test('enumerated fields reject unknown values', () => {
  assert.match(validateConfig({ approvalTimeoutAction: 'nope' }).issues[0].message, /must be one of/)
  assert.match(validateConfig({ unknownArgsPolicy: 'maybe' }).issues[0].message, /must be one of/)
  assert.deepEqual(validateConfig({ approvalTimeoutAction: 'wait' }), { value: { approvalTimeoutAction: 'wait' } })
})

test('list fields must hold strings', () => {
  assert.match(validateConfig({ safeCommands: [1] }).issues[0].message, /array of strings/)
  assert.match(validateConfig({ watchedSessions: 'abc' }).issues[0].message, /array of strings/)
})

test('safeCommands entries must be valid, bounded regular expressions', () => {
  assert.match(validateConfig({ safeCommands: ['([unclosed'] }).issues[0].message, /not a valid regular expression/)
  assert.match(validateConfig({ safeCommands: ['x'.repeat(300)] }).issues[0].message, /at most 200/)
  assert.deepEqual(validateConfig({ safeCommands: ['^pwsh .*git status'] }), { value: { safeCommands: ['^pwsh .*git status'] } })
})

test('a non-object config is reported instead of throwing', () => {
  const result = validateConfig('nonsense')
  assert.match(result.issues[0].message, /must be an object/)
})

test('摘要与文档的枚举只接受约定值', () => {
  assert.deepEqual(validateConfig({ summaryMode: 'digest' }), { value: { summaryMode: 'digest' } })
  assert.deepEqual(validateConfig({ summaryMode: 'auto', docMode: 'daily' }), { value: { summaryMode: 'auto', docMode: 'daily' } })
  // `session` is the default: one document per conversation, rolled when long.
  assert.deepEqual(validateConfig({ docMode: 'session' }), { value: { docMode: 'session' } })
  assert.match(validateConfig({ summaryMode: 'llm' }).issues[0].message, /must be one of: digest, auto, off/)
  assert.match(validateConfig({ docMode: 'per-turn' }).issues[0].message, /must be one of: off, session, daily/)
})

test('摘要数值受上下界约束，越界会被拒绝而不是截断', () => {
  assert.deepEqual(validateConfig({ summaryMaxPoints: 3, summaryPointChars: 80 }), {
    value: { summaryMaxPoints: 3, summaryPointChars: 80 },
  })
  assert.match(validateConfig({ summaryMaxPoints: 0 }).issues[0].message, /between 1 and 8/)
  assert.match(validateConfig({ summaryMaxPoints: 9 }).issues[0].message, /between 1 and 8/)
  assert.match(validateConfig({ summaryLlmTimeoutMs: 100 }).issues[0].message, /between 500 and 60000/)
  assert.match(validateConfig({ docSectionChars: 100 }).issues[0].message, /between 500 and 50000/)
})

test('已删除的 attachFullArgs 不再被当成已知字段校验，但也不会丢失', () => {
  // The field is gone from FIELDS; an old profile that still carries it must not
  // fail validation (validateConfig only checks known keys, and keeps the rest).
  const result = validateConfig({ attachFullArgs: 'nonsense' })
  assert.deepEqual(result, { value: { attachFullArgs: 'nonsense' } })
})

test('interactiveCards 默认开启且可关闭', () => {
  assert.equal(Config.dict.interactiveCards.type, 'boolean')
  assert.equal(Config.dict.interactiveCards.meta.default, true)
  assert.equal(normalizeSettings({}).interactiveCards, true)
  assert.equal(normalizeSettings({ interactiveCards: false }).interactiveCards, false)
})

test('常用设置字段标记为 volatile 以支持插件页即时编辑', () => {
  const live = [
    'bridgeUnwatched', 'notifyOnTurnEnd', 'notifyOnError',
    'approvalTimeoutMs', 'approvalTimeoutAction', 'questionTimeoutMs',
    'fallbackDelayMs', 'nativeTimeoutMs',
    'backgroundChars', 'approvalArgsChars',
    'summaryMode', 'summaryMaxPoints', 'summaryPointChars',
    'docMode', 'questionDoc', 'docSectionChars',
  ]
  for (const key of live) {
    assert.equal(Config.dict[key].meta.volatile, true, `${key} must be volatile`)
  }
  for (const key of ['interactiveCards', 'larkCli', 'cwd', 'stateDir', 'watchedSessions', 'safeCommands', 'attachFiles', 'webPollMs']) {
    assert.notEqual(Config.dict[key].meta.volatile, true, `${key} must stay an ordinary config field`)
  }
})

test('schema 与 DSH settings 和 loader 的 Schemastery 兼容面一致', () => {
  assert.equal(Config['~standard'].vendor, 'schemastery')
  assert.equal(typeof Config.toJSON, 'function')
  const live = Object.entries(Config.dict).filter(([, node]) => node.meta.volatile === true).map(([key]) => key)
  for (const key of live) {
    const node = Config.dict[key]
    assert.equal(typeof node.toJSON, 'function', key)
    const envelope = node.toJSON()
    assert.equal(typeof envelope.uid, 'number', key)
    assert.equal(typeof envelope.refs, 'object', key)
    assert.equal(envelope.refs[envelope.uid].meta.volatile, true, key)
    assert.equal(typeof node[Symbol.for('schemastery')], 'boolean', key)
  }
  const envelope = Config.toJSON()
  assert.equal(typeof envelope.uid, 'number')
  assert.equal(typeof envelope.refs, 'object')
})

test('~standard 输出可更新的 Volatile 引用，普通字段保持普通值', () => {
  const result = Config['~standard'].validate({ bridgeUnwatched: false, larkCli: 'C:/lark-cli.exe' })
  assert.equal(result.issues, undefined)
  assert.equal(result.value.larkCli, 'C:/lark-cli.exe')
  assert.equal(result.value.bridgeUnwatched.get(), false)
  const write = Symbol.for('cosmokit.volatile.write')
  assert.equal(typeof result.value.bridgeUnwatched[write], 'function')
  const settings = normalizeSettings(result.value)
  assert.equal(settings.bridgeUnwatched, false)
  result.value.bridgeUnwatched[write](true)
  assert.equal(settings.bridgeUnwatched, true)
})
