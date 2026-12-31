import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Config } from '../src/config.js'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

function loadClient() {
  let definition
  new Function('window', source)({
    __ModuleLoader__: { load(value) { definition = value } },
  })
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  }
  const module = definition.factory((name) => {
    if (name === 'react') return fakeReact
    throw new Error(`unexpected module ${name}`)
  })
  return module
}

const client = loadClient()
const testing = client.__testing
const liveKeys = Object.entries(Config.dict)
  .filter(([, node]) => node.meta.volatile === true)
  .map(([key]) => key)
  .sort()

const ACCEPTED = Object.freeze({
  bridgeUnwatched: true,
  notifyOnTurnEnd: true,
  notifyOnError: true,
  approvalTimeoutMs: 600_000,
  approvalTimeoutAction: 'reject',
  questionTimeoutMs: 0,
  fallbackDelayMs: 15_000,
  nativeTimeoutMs: 1_800_000,
  backgroundChars: 200,
  approvalArgsChars: 800,
  summaryMode: 'auto',
  summaryMaxPoints: 3,
  summaryPointChars: 60,
  docMode: 'session',
  questionDoc: true,
  docSectionChars: 8_000,
})

test('客户端设置字段与 Host 的 volatile 字段一一对应', () => {
  const fields = testing.SETTINGS_GROUPS.flatMap(group => group.fields)
  assert.deepEqual(fields.map(field => field.key).sort(), liveKeys)
  assert.equal(fields.length, 16)
  for (const field of fields) {
    const node = Config.dict[field.key]
    if (node.type === 'boolean') {
      assert.equal(field.kind, 'boolean', field.key)
    } else if (node.type === 'number') {
      assert.equal(field.kind, 'number', field.key)
      assert.equal(field.min, node.meta.min, `${field.key} min`)
      assert.equal(field.max, node.meta.max, `${field.key} max`)
    } else if (node.type === 'union') {
      assert.equal(field.kind, 'enum', field.key)
      assert.deepEqual(field.options.map(option => option.value), node.list.map(option => option.value), field.key)
    } else {
      assert.fail(`${field.key} has unsupported live type ${node.type}`)
    }
  }
})

test('中英文案覆盖设置页全部可见文本', () => {
  const chrome = [
    'settingsSummary', 'settingsIntro', 'settingsLoading', 'settingsUnavailable', 'settingsReadOnly',
    'settingsSave', 'settingsSaving', 'settingsSaved', 'settingsNoChanges', 'settingsSaveFailed',
    'settingsSaveError', 'settingsInvalid', 'settingsErrorNumber', 'settingsErrorRange', 'settingsErrorEnum',
  ]
  for (const lang of ['zh', 'en']) {
    const dictionary = testing.dictionaries[lang]
    for (const key of chrome) assert.equal(typeof dictionary[key], 'string', `${lang}.${key}`)
    for (const group of testing.SETTINGS_GROUPS) {
      assert.equal(typeof dictionary[group.titleKey], 'string', `${lang}.${group.titleKey}`)
      for (const field of group.fields) {
        assert.equal(typeof dictionary[field.labelKey], 'string', `${lang}.${field.labelKey}`)
        assert.equal(typeof dictionary[field.descriptionKey], 'string', `${lang}.${field.descriptionKey}`)
        for (const option of field.options ?? []) {
          assert.equal(typeof dictionary[option.labelKey], 'string', `${lang}.${option.labelKey}`)
        }
      }
    }
  }
})

test('草稿把数值转成可编辑字符串，布尔与枚举保持原样', () => {
  const draft = testing.settingsDraft(ACCEPTED)
  assert.equal(draft.approvalTimeoutMs, '600000')
  assert.equal(draft.questionTimeoutMs, '0')
  assert.equal(draft.backgroundChars, '200')
  assert.equal(draft.bridgeUnwatched, true)
  assert.equal(draft.docMode, 'session')
})

test('没有修改时不产生配置写入操作', () => {
  const draft = testing.settingsDraft(ACCEPTED)
  const result = testing.collectSettingsOps(draft, ACCEPTED)
  assert.equal(result.ok, true)
  assert.deepEqual(result.ops, [])
  assert.deepEqual(result.errors, {})
})

test('有修改时只提交改动字段，数值按数字写入', () => {
  const draft = testing.settingsDraft(ACCEPTED)
  draft.notifyOnError = false
  draft.approvalTimeoutMs = '300000'
  draft.approvalTimeoutAction = 'wait'
  const result = testing.collectSettingsOps(draft, ACCEPTED)
  assert.equal(result.ok, true)
  assert.equal(result.ops.length, 3)
  const byKey = Object.fromEntries(result.ops.map(op => [op.path[0], op]))
  assert.deepEqual(byKey.notifyOnError, { op: 'set', path: ['notifyOnError'], value: false })
  assert.deepEqual(byKey.approvalTimeoutMs, { op: 'set', path: ['approvalTimeoutMs'], value: 300000 })
  assert.deepEqual(byKey.approvalTimeoutAction, { op: 'set', path: ['approvalTimeoutAction'], value: 'wait' })
})

test('数字、范围和枚举错误会阻止整次保存', () => {
  const draft = testing.settingsDraft(ACCEPTED)
  draft.notifyOnTurnEnd = false
  draft.approvalTimeoutMs = ''
  draft.backgroundChars = '200000'
  draft.summaryMode = 'bogus'
  draft.notifyOnError = 'yes'
  const result = testing.collectSettingsOps(draft, ACCEPTED)
  assert.equal(result.ok, false)
  assert.deepEqual(result.ops, [])
  assert.equal(result.errors.approvalTimeoutMs.code, 'number')
  assert.equal(result.errors.backgroundChars.code, 'range')
  assert.equal(result.errors.backgroundChars.min, 0)
  assert.equal(result.errors.backgroundChars.max, 100000)
  assert.equal(result.errors.summaryMode.code, 'enum')
  assert.equal(result.errors.notifyOnError.code, 'boolean')
})

test('保存通过 form.mutate 提交修改与修订号', async () => {
  const draft = testing.settingsDraft(ACCEPTED)
  draft.notifyOnTurnEnd = false
  draft.approvalTimeoutMs = '120000'
  const calls = []
  const form = {
    state: { revision: 7 },
    mutate: async (ops, revision) => { calls.push({ ops, revision }); return true },
  }
  const result = await testing.submitSettings(form, draft, ACCEPTED)
  assert.equal(result.status, 'saved')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].revision, 7)
  assert.deepEqual(calls[0].ops.map(op => op.path[0]), ['notifyOnTurnEnd', 'approvalTimeoutMs'])
})

test('保存跳过无修改或本地非法输入，不调用 mutate', async () => {
  let calls = 0
  const form = { state: { revision: 1 }, mutate: async () => { calls += 1; return true } }
  const unchanged = await testing.submitSettings(form, testing.settingsDraft(ACCEPTED), ACCEPTED)
  assert.equal(unchanged.status, 'unchanged')
  const invalidDraft = testing.settingsDraft(ACCEPTED)
  invalidDraft.approvalTimeoutMs = '10'
  const invalid = await testing.submitSettings(form, invalidDraft, ACCEPTED)
  assert.equal(invalid.status, 'invalid')
  assert.equal(invalid.errors.approvalTimeoutMs.code, 'range')
  assert.equal(calls, 0)
})

test('Host 拒绝或传输失败时如实返回', async () => {
  const draft = testing.settingsDraft(ACCEPTED)
  draft.notifyOnError = false
  const refused = await testing.submitSettings({ state: { revision: 2 }, mutate: async () => false }, draft, ACCEPTED)
  assert.equal(refused.status, 'refused')
  const failed = await testing.submitSettings({
    state: { revision: 2 },
    mutate: async () => { throw new Error('network down') },
  }, draft, ACCEPTED)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.message, 'network down')
})

test('浏览器插件注入 configForms 并依赖插件管理与设置客户端服务', () => {
  assert.ok(client.inject.includes('configForms'))
  const inject = manifest.dsh?.client?.inject ?? []
  assert.ok(inject.includes('@deepseek-ai/dsh-client-ui-plugin-manager'))
  assert.ok(inject.includes('@deepseek-ai/dsh-client-ui-settings'))
})

test('设置页签配置页注册到 plugins.bundle.config，并等待 settings 命名空间被服务', () => {
  const injected = []
  const registrations = []
  const whileServedCalls = []
  let serve
  const ctx = {
    configForms: {
      whileServed(namespaces, register) {
        whileServedCalls.push(namespaces)
        serve = register
        return 'while-served-dispose'
      },
    },
    slots: {
      inject: (name, callback) => { injected.push(name); return callback() },
      register: (options, render) => { registrations.push({ options, render }); return 'slot-dispose' },
    },
  }
  const form = { name: 'shared-form' }
  const dispose = testing.registerSettingsPage(ctx, key => `T:${key}`, form)
  assert.equal(dispose, 'while-served-dispose')
  assert.deepEqual(whileServedCalls, [['dsh-feishu-relay']])
  assert.deepEqual(injected, [])
  serve()
  assert.deepEqual(injected, ['plugins.bundle.config'])
  assert.equal(registrations.length, 1)
  assert.deepEqual(registrations[0].options, {
    name: 'plugins.bundle.config',
    key: 'dsh-feishu-relay',
    locale: 'feishuRelay',
  })
  const render = registrations[0].render
  assert.equal(render({ view: 'summary' }), 'T:settingsSummary')
  const page = render({ view: 'page' })
  assert.equal(page.type.name, 'RelaySettings')
  assert.equal(page.props.form, form)
})

test('client.js 实际注册了设置页签配置页', () => {
  assert.deepEqual(testing.SETTINGS_SLOT, {
    name: 'plugins.bundle.config',
    key: 'dsh-feishu-relay',
  })
  assert.match(source, /name:\s*'plugins\.bundle\.config'/)
  assert.match(source, /configForms\.whileServed\(/)
  assert.match(source, /registerSettingsPage\(ctx, t, /)
})
