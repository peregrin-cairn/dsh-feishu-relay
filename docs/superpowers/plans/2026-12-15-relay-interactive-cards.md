# dsh-feishu-relay 交互卡片 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 审批与单选提问改用飞书交互卡片按钮，同时保留引用回复文本兜底。

**Architecture:** 新增纯函数 `src/cards.js` 负责卡片 JSON 与动作值编解码，`src/card-actions.js` 负责回调校验/去重/结算；`bridge.js` 扩展为双事件消费者（`im.message.receive_v1` + 可选 `card.action.trigger`）并新增发送/更新卡片命令；`index.js` 把回调路由到现有 waiter，`questions.js`/`approvals.js` 按条件发送交互卡并在卡片来源回答时更新卡片。

**Tech Stack:** Node ESM、node:test、lark-cli（`event consume`、`im +messages-send --msg-type interactive`、`api POST /open-apis/interactive/v1/card/update`）、DSH Cordis 插件 API。

**Spec:** `docs/superpowers/specs/2026-12-15-relay-interactive-cards-design.md`

## Global Constraints

- 现有纯文本路径与引用回复 `1`/`2` 必须继续有效；卡片更新失败时回退文本回执。
- 卡片回调只接受 `operator_id === ownerOpenId`；未知/过期/重复回调静默忽略并记日志。
- 不改变现有消息前缀词汇与字段名；审批/提问卡头部沿用 `【审批 · 需你确认】` / `【提问 · 需你回复】`。
- 不新增第三方依赖；不升级版本号与 `index.json`。
- 代码保持无分号风格与现有中文文案。
- 真机按钮点击需要用户在飞书开发者后台开启回调配置；无法预检，文档写明。

---

### Task 1: 卡片纯函数模块与配置字段

**Files:**
- Create: `src/cards.js`
- Modify: `src/config.js`
- Modify: `test/config.test.js`
- Test: `test/cards.test.js`

**Interfaces:**
- Produces:
  - `CARD_KIND = 'dsh-feishu-relay'`
  - `MAX_QUESTION_OPTIONS = 6`
  - `canUseQuestionCard(question): boolean`
  - `buildActionValue({ action, requestId, questionId, optionIndex, decision }): object`
  - `parseActionValue(raw): ({ action, requestId, questionId, optionIndex, decision }) | undefined`
  - `acceptCardAction(event, { ownerOpenId }): boolean`
  - `buildApprovalCard({ label, command, risk, argsChars, actionBase }): object`
  - `buildQuestionCard({ label, header, question, detail, context, options, docUrl, actionBase }): object`
  - `buildResolvedCard(card, resultText): object`

- [ ] **Step 1: 阅读 lark 卡片 2.0 schema 与按钮文档**
  Run: `lark-cli skills read lark-im/references/card/card-2.0-schema.md`；`lark-cli skills read lark-im/references/card/components/button.md`
  确认 Card 2.0 根结构（`schema:"2.0"`、`header.title.content`、`body.elements`）、按钮 `behaviors:[{type:'callback', value:{...}}]` 合法。

- [ ] **Step 2: 写失败测试 `test/cards.test.js`**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptCardAction,
  buildApprovalCard,
  buildQuestionCard,
  buildResolvedCard,
  canUseQuestionCard,
  parseActionValue,
} from '../src/cards.js'

test('canUseQuestionCard 只接受单选且有 1..6 个选项', () => {
  assert.equal(canUseQuestionCard({ options: [{ label: 'A' }] }), true)
  assert.equal(canUseQuestionCard({ options: [{ label: 'A' }], multiSelect: true }), false)
  assert.equal(canUseQuestionCard({ options: [] }), false)
  assert.equal(canUseQuestionCard({ options: Array.from({ length: 7 }, (_, i) => ({ label: `o${i}` })) }), false)
})

test('审批卡包含两个回调按钮，动作值可往返解析', () => {
  const card = buildApprovalCard({
    label: 'T · s1', command: 'bash "npm test"', risk: '会运行测试', argsChars: 800,
    actionBase: { action: 'approval', requestId: 'a:s1:c1' },
  })
  assert.equal(card.schema, '2.0')
  assert.ok(JSON.stringify(card).includes('批准'))
  const buttons = card.body.elements.filter(el => el.tag === 'button')
  assert.equal(buttons.length, 2)
  const values = buttons.map(btn => btn.behaviors[0].value)
  assert.deepEqual(parseActionValue(JSON.stringify(values[0])), {
    kind: 'dsh-feishu-relay', action: 'approval', requestId: 'a:s1:c1', decision: 'approve',
  })
  assert.equal(values[1].decision, 'reject')
  assert.ok(JSON.stringify(card).includes('回复 1 批准 / 2 拒绝'))
})

test('单选提问卡每个选项一个按钮', () => {
  const card = buildQuestionCard({
    label: 'T · s1', header: '选择', question: '怎么处理？', detail: '', context: '背景',
    options: [{ label: '甲' }, { label: '乙' }], docUrl: 'https://x/doc',
    actionBase: { action: 'question', requestId: 'q:s1:r1', questionId: 'q1' },
  })
  const buttons = card.body.elements.filter(el => el.tag === 'button')
  assert.equal(buttons.length, 2)
  const parsed = parseActionValue(JSON.stringify(buttons[1].behaviors[0].value))
  assert.deepEqual(parsed, {
    kind: 'dsh-feishu-relay', action: 'question', requestId: 'q:s1:r1', questionId: 'q1', optionIndex: 1,
  })
})

test('非法动作值返回 undefined；卡片回调只接受 owner', () => {
  assert.equal(parseActionValue('not json'), undefined)
  assert.equal(parseActionValue(JSON.stringify({ kind: 'other' })), undefined)
  const event = {
    type: 'card.action.trigger', operator_id: 'ou_owner', message_id: 'om_1',
    action_value: JSON.stringify({ kind: 'dsh-feishu-relay', action: 'approval', requestId: 'a', decision: 'approve' }),
  }
  assert.equal(acceptCardAction(event, { ownerOpenId: 'ou_owner' }), true)
  assert.equal(acceptCardAction(event, { ownerOpenId: 'ou_other' }), false)
  assert.equal(acceptCardAction(event, {}), false)
  assert.equal(acceptCardAction({ ...event, type: 'im.message.receive_v1' }, { ownerOpenId: 'ou_owner' }), false)
})

test('结果卡去掉按钮并追加结果文字', () => {
  const card = buildApprovalCard({
    label: 'T · s1', command: 'ls', risk: '', argsChars: 800,
    actionBase: { action: 'approval', requestId: 'a:s1:c1' },
  })
  const resolved = buildResolvedCard(card, '已批准')
  assert.equal(resolved.body.elements.some(el => el.tag === 'button'), false)
  assert.ok(JSON.stringify(resolved).includes('已批准'))
})
```

`test/config.test.js` 追加：

```js
test('interactiveCards 默认开启且可关闭', () => {
  assert.equal(Config.dict.interactiveCards.type, 'boolean')
  assert.equal(Config.dict.interactiveCards.meta.default, true)
  assert.equal(normalizeSettings({}).interactiveCards, true)
  assert.equal(normalizeSettings({ interactiveCards: false }).interactiveCards, false)
})
```

- [ ] **Step 3: 运行测试确认失败**

Run: `node test/cards.test.js`
Expected: FAIL `Cannot find module .../src/cards.js`

- [ ] **Step 4: 实现 `src/config.js` 字段**

在 `FIELDS` 中 `attachFiles` 之后加入：

```js
  interactiveCards: boolean('审批与单选提问发交互卡片按钮（需在飞书开发者后台开启 card.action.trigger 回调配置）；关闭后回退纯文本卡与引用回复。', true),
```

- [ ] **Step 5: 实现 `src/cards.js`**

关键实现（可配合现有 `format.js` 的 `oneLine/truncate/stripMarkdown/condense/formatDuration`）：

```js
import { PREFIX, condense, oneLine, stripMarkdown, truncate } from './format.js'

export const CARD_KIND = 'dsh-feishu-relay'
export const MAX_QUESTION_OPTIONS = 6

export function canUseQuestionCard(question) {
  return question?.multiSelect !== true
    && Array.isArray(question?.options)
    && question.options.length > 0
    && question.options.length <= MAX_QUESTION_OPTIONS
}

export function buildActionValue({ action, requestId, questionId, optionIndex, decision }) {
  const value = { kind: CARD_KIND, action, requestId }
  if (questionId !== undefined) value.questionId = questionId
  if (optionIndex !== undefined) value.optionIndex = optionIndex
  if (decision !== undefined) value.decision = decision
  return value
}

export function parseActionValue(raw) {
  let value
  try { value = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return undefined }
  if (value === null || typeof value !== 'object' || value.kind !== CARD_KIND) return undefined
  if (value.action !== 'approval' && value.action !== 'question') return undefined
  if (typeof value.requestId !== 'string' || value.requestId === '') return undefined
  if (value.action === 'approval') {
    if (value.decision !== 'approve' && value.decision !== 'reject') return undefined
    return { kind: CARD_KIND, action: 'approval', requestId: value.requestId, decision: value.decision }
  }
  if (typeof value.questionId !== 'string' || value.questionId === '') return undefined
  if (!Number.isInteger(value.optionIndex) || value.optionIndex < 0) return undefined
  return { kind: CARD_KIND, action: 'question', requestId: value.requestId, questionId: value.questionId, optionIndex: value.optionIndex }
}

export function acceptCardAction(event, { ownerOpenId } = {}) {
  if (event === null || typeof event !== 'object') return false
  const owner = String(ownerOpenId ?? '')
  if (owner === '') return false
  if (event.type !== 'card.action.trigger') return false
  if (event.operator_id !== owner) return false
  if (typeof event.message_id !== 'string' || event.message_id === '') return false
  if (typeof event.action_value !== 'string' || event.action_value === '') return false
  return true
}
```

`buildApprovalCard` 返回 Card 2.0 对象：header 标题 `【审批 · 需你确认】${oneLine(label)}`；body.elements 依次为：
1. `{ tag: 'markdown', content: 命令行 + 风险行 + 文本兜底提示 }`（命令使用 `truncate(oneLine(stripMarkdown(command, { keepCode: true })), Math.max(40, Number(argsChars) || 800))`；风险 `truncate(oneLine(stripMarkdown(risk)), 80)`）；
2. 两个按钮：
```js
{ tag: 'button', text: { tag: 'plain_text', content: '批准本次（仅这一次）' }, type: 'primary_filled',
  behaviors: [{ type: 'callback', value: buildActionValue({ ...actionBase, decision: 'approve' }) }] }
{ tag: 'button', text: { tag: 'plain_text', content: '拒绝' }, type: 'danger',
  behaviors: [{ type: 'callback', value: buildActionValue({ ...actionBase, decision: 'reject' }) }] }
```
提示行固定含 `按钮无反应时可引用回复 1 批准 / 2 拒绝`。

`buildQuestionCard`：header `【提问 · 需你回复】${oneLine(label)}`；markdown 文本含问题/背景（用现有 `condense` 与 `detail`/docUrl 逻辑，与文本卡一致）；每个选项一个 `button`（type 首个 `primary_filled`、其余 `default`，`content: truncate(oneLine(option.label), 60)`，value 为 `buildActionValue({ ...actionBase, action: 'question', optionIndex: index })`）；末尾 markdown 加 `也可引用回复序号或直接回复文字。` 与 `详情：url`。

`buildResolvedCard(card, resultText)`：`structuredClone(card)` 后把 `body.elements` 中 `tag === 'button'` 的项移除，追加 `{ tag: 'markdown', content: `**${oneLine(resultText)}**` }`。

- [ ] **Step 6: 运行测试通过并提交**

Run: `node test/cards.test.js; node test/config.test.js; node test/config-normalize.test.js`
Expected: PASS

```bash
git add src/cards.js src/config.js test/cards.test.js test/config.test.js
git commit -m "feat: add interactive card builders and config"
```

---

### Task 2: bridge 双消费者与卡片收发命令

**Files:**
- Modify: `src/bridge.js`
- Modify: `src/content.js`
- Test: `test/bridge.test.js`
- Test: `test/content.test.js`

**Interfaces:**
- Consumes: `acceptCardAction` from `./cards.js`
- Produces:
  - `createFeishuBridge({ ..., config })`：仅当 `config.interactiveCards === true` 时启动 `card.action.trigger` 消费者；`isReady()` 需所有已启用消费者 ready。
  - `bridge.sendCard(card, key)`（`--msg-type interactive --content <json>`）
  - `bridge.updateCard(token, card)`（临时文件 + `api POST /open-apis/interactive/v1/card/update --as bot --data @file`，`finally` 删除临时文件）
  - `withContent` 转发 `sendCard(card, key, options)`（`options.text` 用于附件扫描）与 `updateCard(token, card)`。

- [ ] **Step 1: 写失败测试**

`test/bridge.test.js` 追加：

```js
test('interactiveCards 开启时同时启动文本与卡片两个事件消费者', () => {
  const args = []
  const subprocess = {
    spawn: ({ argv }) => {
      args.push(argv)
      return { stdout: { on: () => {} }, stderr: { on: () => {} }, terminate: () => {}, done: new Promise(() => {}) }
    },
  }
  const bridge = createFeishuBridge({
    subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example', interactiveCards: true },
  })
  bridge.start()
  const keys = args.map(argv => argv[4])
  assert.deepEqual(keys.sort(), ['card.action.trigger', 'im.message.receive_v1'])
  bridge.stop()
})

test('两个消费者都 ready 后 bridge 才 ready', () => {
  const children = []
  const subprocess = {
    spawn: () => {
      const child = { stderrHandlers: [], stdout: { on: () => {} }, terminate: () => {}, done: new Promise(() => {}) }
      child.stderr = { on: (_e, fn) => child.stderrHandlers.push(fn) }
      children.push(child)
      return child
    },
  }
  const bridge = createFeishuBridge({
    subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example', interactiveCards: true },
  })
  bridge.start()
  for (const h of children[0].stderrHandlers) h('[event] ready event_key=im.message.receive_v1\n')
  assert.equal(bridge.isReady(), false)
  for (const h of children[1].stderrHandlers) h('[event] ready event_key=card.action.trigger\n')
  assert.equal(bridge.isReady(), true)
  bridge.stop()
})

test('sendCard 使用 interactive 内容；updateCard 用临时文件并清理', async () => {
  const calls = []
  const subprocess = {
    spawn: ({ argv }) => {
      calls.push(argv)
      const child = {
        stdout: { on: () => {} }, stderr: { on: () => {} }, done: Promise.resolve({ exitCode: 0 }),
      }
      return child
    },
  }
  const bridge = createFeishuBridge({
    subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example', interactiveCards: true }, whenReady: async () => {},
  })
  await bridge.sendCard({ schema: '2.0' }, 'k1')
  const send = calls.at(-1)
  assert.ok(send.includes('--msg-type'))
  assert.equal(send[send.indexOf('--msg-type') + 1], 'interactive')
  assert.ok(send.includes(JSON.stringify({ schema: '2.0' })))
  await bridge.updateCard('tok_1', { schema: '2.0' })
  const update = calls.at(-1)
  assert.equal(update[1], 'api')
  assert.equal(update[2], 'POST')
  assert.equal(update[3], '/open-apis/interactive/v1/card/update')
  assert.ok(update[update.indexOf('--data') + 1].startsWith('@'))
})
```

`test/content.test.js` 追加：

```js
test('包装层转发 sendCard 并对可读文本补发附件', async () => {
  const sent = []
  const inner = {
    ready: true, isReady: () => true, start() {}, stop() {},
    sendCard: async (card, key) => { sent.push(['card', card, key]); return { data: { message_id: 'om_c' } } },
    updateCard: async (token, card) => { sent.push(['update', token, card]); return {} },
    sendFile: async (file, key) => { sent.push(['file', file, key]); return {} },
    send: async () => ({}), reply: async () => ({}), sendMarkdown: async () => ({}),
  }
  const wrapped = withContent(inner, { cwd: process.cwd(), attach: true })
  await wrapped.sendCard({ schema: '2.0' }, 'k', { text: '见 README.md' })
  await wrapped.updateCard('tok', { schema: '2.0' })
  assert.equal(sent[0][0], 'card')
  assert.equal(sent[1][0], 'update')
})
```

（附件路径用临时目录内真实文件测试时，改用 `mkdtempSync` 创建 `README.md` 并传 `cwd` 为该目录，断言 `sent` 含 `file` 项。）

- [ ] **Step 2: 运行测试确认失败**

Run: `node test/bridge.test.js; node test/content.test.js`
Expected: FAIL（无 `sendCard` / 仍只有一个消费者）

- [ ] **Step 3: 重构 `src/bridge.js`**

- 消费者定义：
```js
const CONSUMERS = [
  { key: 'im.message.receive_v1', kind: 'message' },
  ...(config.interactiveCards === true ? [{ key: 'card.action.trigger', kind: 'card' }] : []),
]
```
注意默认仅文本消费者（测试与旧配置无 `interactiveCards` 时行为不变；index 传入 normalized settings 默认 true）。
- 为每个消费者维护 `{ key, kind, handle, timer, ready, failures, windowStart, generation }`；保留现有单消费者 test 语义。
- `spawnConsumer(consumer)` 捕获 `myGeneration = ++consumer.generation`；stdout 逐行解析：
  - `kind === 'card'`：`if (!acceptCardAction(event, config)) continue`
  - 否则 `if (!acceptEvent(event, config)) continue`
  - 再 `onEvent?.(event)`
- stderr 匹配 `[event] ready event_key=`（或包含 key）时设 `consumer.ready = true`。
- done 回调检查 `myGeneration !== consumer.generation` 后忽略；重试定时器同理。
- `start()` 遍历所有消费者（已有 handle/timer 的跳过）；`restart()`/`stop()` 遍历停掉再重启/停止，重置 ready 与 generation；`isReady()`/`ready` 返回所有消费者均 ready（消费者数组非空）。
- 新增：
```js
export function buildCardSendArgs({ userId, card, key }) {
  return ['im', '+messages-send', '--as', 'bot', '--user-id', String(userId ?? ''),
    '--msg-type', 'interactive', '--content', JSON.stringify(card ?? {}),
    '--idempotency-key', String(key ?? ''), '--json']
}
```
`sendCard(card, key)` 调用 `run(buildCardSendArgs({ userId: config.ownerOpenId, card, key }))`。
`updateCard(token, card)`：写入 `join(tmpdir(), \`dsh-feishu-relay-card-${randomUUID()}.json\`)` 的 `{ token, card }`，调用 `run(['api', 'POST', '/open-apis/interactive/v1/card/update', '--as', 'bot', '--data', \`@${file}\`])`，`finally` 中 `rmSync(file, { force: true })`。
- `src/content.js`：转发上述两个方法；`sendCard` 发送后当 `options.attach !== false` 且 `options.text` 非空时调用 `deliverReferenced(options.text, key)`。

- [ ] **Step 4: 运行测试通过并提交**

Run: `node test/bridge.test.js; node test/content.test.js`
Expected: PASS（既有 restart/stop/单消费者测试仍全部通过）

```bash
git add src/bridge.js src/content.js test/bridge.test.js test/content.test.js
git commit -m "feat: dual event consumers and interactive card transport"
```

---

### Task 3: 卡片回调处理模块

**Files:**
- Create: `src/card-actions.js`
- Test: `test/card-actions.test.js`

**Interfaces:**
- Consumes: `acceptCardAction`, `parseActionValue` from `./cards.js`; `relayKey` from `./keys.js`.
- Produces: `createCardActionHandler({ waits, bridge, config, logger }) => (event) => boolean`；`waits` 条目需含 `{ kind, questionId, optionCount, messageIds, currentMessageId, resolve }`。

- [ ] **Step 1: 写失败测试 `test/card-actions.test.js`**

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCardActionHandler } from '../src/card-actions.js'

const makeWaiter = (over = {}) => ({
  kind: 'approval', messageIds: ['om_1'], currentMessageId: 'om_1', allowUnquoted: false,
  resolve(value) { makeWaiter.lastResolved = value }, ...over,
})
const makeEvent = (over = {}) => ({
  type: 'card.action.trigger', operator_id: 'ou_owner', message_id: 'om_1',
  event_id: `ev_${Math.random()}`, token: 'tok_1',
  action_value: JSON.stringify({ kind: 'dsh-feishu-relay', action: 'approval', requestId: 'a:s1:c1', decision: 'approve' }),
  ...over,
})

test('审批按钮回调结算 waiter 并携带卡片 token', () => {
  const waits = new Map([['a:s1:c1', makeWaiter()]])
  const handler = createCardActionHandler({ waits, bridge: {}, config: { ownerOpenId: 'ou_owner' }, logger: {} })
  assert.equal(handler(makeEvent()), true)
  assert.equal(waits.has('a:s1:c1'), false)
  assert.deepEqual(makeWaiter.lastResolved, { text: '1', messageId: undefined, card: { token: 'tok_1', messageId: 'om_1' } })
})

test('非 owner 回调被忽略', () => {
  const waits = new Map([['a:s1:c1', makeWaiter()]])
  const handler = createCardActionHandler({ waits, bridge: {}, config: { ownerOpenId: 'ou_owner' }, logger: {} })
  handler(makeEvent({ operator_id: 'ou_other' }))
  assert.equal(waits.has('a:s1:c1'), true)
})

test('同一 event_id 只处理一次', () => {
  const waits = new Map([['a:s1:c1', makeWaiter()]])
  let resolved = 0
  waits.get('a:s1:c1').resolve = () => { resolved += 1 }
  const event = makeEvent({ event_id: 'ev_same' })
  const handler = createCardActionHandler({ waits, bridge: {}, config: { ownerOpenId: 'ou_owner' }, logger: {} })
  handler(event); handler(event)
  assert.equal(resolved, 1)
})

test('旧题卡不结算当前 waiter', async () => {
  const replies = []
  const waits = new Map([['q:s1:r1', makeWaiter({
    kind: 'question', questionId: 'q2', optionCount: 2, messageIds: ['om_old', 'om_new'], currentMessageId: 'om_new',
  })]])
  const handler = createCardActionHandler({
    waits, bridge: { reply: async (mid, text) => { replies.push({ mid, text }) } },
    config: { ownerOpenId: 'ou_owner' }, logger: {},
  })
  handler(makeEvent({
    message_id: 'om_old',
    action_value: JSON.stringify({ kind: 'dsh-feishu-relay', action: 'question', requestId: 'q:s1:r1', questionId: 'q2', optionIndex: 0 }),
  }))
  assert.equal(waits.has('q:s1:r1'), true)
  assert.equal(replies.length, 1)
})

test('单选题按钮产出 1-based 选项文本；越界选项被忽略', () => {
  const resolved = []
  const waits = new Map([['q:s1:r1', makeWaiter({
    kind: 'question', questionId: 'q1', optionCount: 2, messageIds: ['om_1'], currentMessageId: 'om_1',
    resolve: (value) => resolved.push(value),
  })]])
  const handler = createCardActionHandler({
    waits, bridge: {}, config: { ownerOpenId: 'ou_owner' }, logger: {},
  })
  handler(makeEvent({ action_value: JSON.stringify({ kind: 'dsh-feishu-relay', action: 'question', requestId: 'q:s1:r1', questionId: 'q1', optionIndex: 5 }) }))
  assert.equal(waits.has('q:s1:r1'), true)
  handler(makeEvent({ action_value: JSON.stringify({ kind: 'dsh-feishu-relay', action: 'question', requestId: 'q:s1:r1', questionId: 'q1', optionIndex: 1 }) }))
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].text, '2')
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node test/card-actions.test.js`
Expected: FAIL `Cannot find module .../src/card-actions.js`

- [ ] **Step 3: 实现 `src/card-actions.js`**

```js
import { acceptCardAction, parseActionValue } from './cards.js'
import { relayKey } from './keys.js'

export function createCardActionHandler({ waits, bridge, config, logger, dedupeLimit = 500 }) {
  const seen = new Set()
  return function handle(event) {
    if (!acceptCardAction(event, config)) return false
    const eventId = String(event.event_id ?? '')
    if (eventId !== '') {
      if (seen.has(eventId)) return true
      seen.add(eventId)
      if (seen.size > dedupeLimit) seen.delete(seen.values().next().value)
    }
    const action = parseActionValue(event.action_value)
    if (action === undefined) return true
    const waiter = waits.get(action.requestId)
    if (waiter === undefined) { logger?.info?.(`card action ignored: no waiter for ${action.requestId}`); return true }
    if (waiter.kind !== action.action) return true
    if (action.questionId !== undefined && waiter.questionId !== action.questionId) return true
    const messageId = String(event.message_id ?? '')
    if (!waiter.messageIds.includes(messageId)) return true
    if (waiter.currentMessageId !== undefined && messageId !== waiter.currentMessageId) {
      if (typeof bridge?.reply === 'function') {
        void bridge.reply(messageId, '这是前面那道题的卡片，请引用最新那条提问来回答。',
          relayKey('qw', `${action.requestId}:${messageId}`)).catch(() => {})
      }
      return true
    }
    if (action.action === 'question' && (waiter.optionCount ?? 0) <= action.optionIndex) return true
    waits.delete(action.requestId)
    const text = action.action === 'approval'
      ? (action.decision === 'approve' ? '1' : '2')
      : String(action.optionIndex + 1)
    waiter.resolve({ text, messageId: undefined, card: { token: event.token, messageId } })
    return true
  }
}
```

- [ ] **Step 4: 运行测试通过并提交**

Run: `node test/card-actions.test.js`
Expected: PASS

```bash
git add src/card-actions.js test/card-actions.test.js
git commit -m "feat: route interactive card actions to pending waiters"
```

---

### Task 4: 接入 responder 与 index

**Files:**
- Modify: `src/questions.js`
- Modify: `src/approvals.js`
- Modify: `src/index.js`
- Modify: `test/questions.test.js`
- Modify: `test/approvals.test.js`

**Interfaces:**
- Consumes: `buildQuestionCard`, `buildApprovalCard`, `buildResolvedCard`, `canUseQuestionCard` from `./cards.js`; `createCardActionHandler` from `./card-actions.js`.
- Produces: 卡片回答载荷带 `card: { token, messageId }`；responder 回答成功后用 `updateCard` 更新结果卡，失败回退文本回执。

- [ ] **Step 1: 写失败测试**

`test/questions.test.js` 追加：

```js
test('单选提问通过 sendCard 发送交互卡，按钮回答后更新卡片且不再发文本回执', async () => {
  const sent = []
  const replies = []
  const updated = []
  const bridge = {
    sendCard: async (card, key) => { sent.push(card); return { data: { message_id: 'om_card' } } },
    send: async (text) => { sent.push(text); return { data: { message_id: 'om_text' } } },
    reply: async (mid, text) => { replies.push({ mid, text }); return {} },
    updateCard: async (token, card) => { updated.push({ token, card }); return {} },
  }
  const responder = createQuestionResponder({
    shouldHandle: () => true, bridge, state: store(), config: { interactiveCards: true },
    waitForAnswer: async () => ({ text: '1', messageId: undefined, card: { token: 'tok_1', messageId: 'om_card' } }),
  })
  await responder({
    agent: { session: { id: 's1' } },
    questions: [{ id: 'q', question: '选一个', options: [{ label: '甲' }, { label: '乙' }] }],
  }, async () => {})
  assert.equal(sent.length, 1)
  assert.equal(sent[0].schema, '2.0')
  assert.equal(updated.length, 1)
  assert.equal(updated[0].token, 'tok_1')
  assert.equal(replies.length, 0)
})
```

`test/approvals.test.js` 追加：

```js
test('审批卡按钮回答后更新卡片，更新失败回退文本回执', async () => {
  const sentCards = []
  const updated = []
  const replies = []
  const bridge = {
    sendCard: async (card) => { sentCards.push(card); return { data: { message_id: 'om_card' } } },
    updateCard: async (token, card) => { updated.push({ token, card }); throw new Error('token expired') },
    reply: async (mid, text) => { replies.push({ mid, text }); return {} },
    send: async () => ({ data: { message_id: 'om_x' } }),
  }
  const responder = createApprovalResponder({
    shouldHandle: () => true, bridge, state: store(), config: { interactiveCards: true },
    lookupArgs: async () => '{"command":"ls"}',
    waitForApproval: async () => ({ decision: 'approve', messageId: undefined, card: { token: 'tok_1', messageId: 'om_card' } }),
  })
  assert.equal(await responder({ agent, toolName: 'pwsh', callId: 'c1', reason: '查看' }, async () => 'x'), 'allowed-once')
  assert.equal(sentCards.length, 1)
  assert.equal(sentCards[0].schema, '2.0')
  assert.equal(updated.length, 1)
  assert.equal(replies.length, 1)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `node test/questions.test.js; node test/approvals.test.js`
Expected: FAIL（sendCard 未被调用 / updateCard 未被调用）

- [ ] **Step 3: 实现 `src/questions.js`**

- 导入 `buildQuestionCard, buildResolvedCard, canUseQuestionCard`。
- 在循环中：
```js
const baseText = renderQuestion(question, label, context, written?.url)
const useCard = config?.interactiveCards !== false
  && canUseQuestionCard(question)
  && typeof bridge.sendCard === 'function'
const actionBase = { action: 'question', requestId, questionId: question.id }
const cardJson = useCard
  ? buildQuestionCard({
    label, header: question.header, question: question.question, detail: question.detail,
    context, options: question.options, docUrl: written?.url, actionBase,
  })
  : undefined
const sent = useCard
  ? await bridge.sendCard(cardJson, relayKey('q', `${requestId}:${question.id}`), { text: baseText })
  : await bridge.send(baseText, relayKey('q', `${requestId}:${question.id}`))
```
- `waitForAnswer` 调用增加 `optionCount: Array.isArray(question.options) ? question.options.length : 0`。
- `normalizeAnswer` 保留 `card: value.card`。
- 回答回执处：
```js
const resultText = `已答复：${describeAnswer(parsed)}`
let cardUpdated = false
if (payload.card?.token !== undefined && cardJson !== undefined && typeof bridge.updateCard === 'function') {
  try {
    await bridge.updateCard(payload.card.token, buildResolvedCard(cardJson, resultText))
    cardUpdated = true
  } catch (error) {
    logger?.warn?.(`card update failed: ${String(error)}`)
  }
}
if (!cardUpdated) {
  await replySafely(bridge, answerMessageId ?? messageId ?? feishuMessageIds.at(-1), renderReceipt({
    action: '已答复', label: receiptLabel, echo: describeAnswer(parsed),
    next: '任务继续执行，结束后推【完成】',
  }), relayKey('qa', `${requestId}:${question.id}`))
}
```
- 其他文本/网页路径保持现状。

- [ ] **Step 4: 实现 `src/approvals.js`**

- 导入 `buildApprovalCard, buildResolvedCard`（以及 `oneLine` 等如需）。
- 计算文本兜底 `const fallbackText = renderApproval(req, args, label, argsChars)`。
- 审批卡发送：
```js
const useCard = config?.interactiveCards !== false && typeof bridge.sendCard === 'function'
const actionBase = { action: 'approval', requestId }
const command = args === undefined || args === ''
  ? `${req.toolName}（读不到参数，以下原因即为可用证据）`
  : `${req.toolName} ${args}`
const cardJson = useCard
  ? buildApprovalCard({ label, command, risk: req.reason, argsChars, actionBase })
  : undefined
let sent
if (useCard) {
  try {
    sent = await bridge.sendCard(cardJson, relayKey('aa', requestId), { text: fallbackText })
  } catch (error) {
    logger?.warn?.(`approval card send failed: ${String(error)}`)
    sent = await safeSend(bridge, fallbackText, relayKey('aa', requestId))
  }
} else {
  sent = await safeSend(bridge, fallbackText, relayKey('aa', requestId))
}
```
（现有 `sent === undefined` 抛错逻辑保留。）
- `normalizeDecision` 返回 `{ decision, messageId, card: value.card }`；结算处保存 `decisionCard`。
- 审批决定后的回执：
```js
const resultText = decision === 'approve' ? '已批准本次调用（仅这一次）' : '已拒绝本次调用'
let cardUpdated = false
if (decisionCard?.token !== undefined && cardJson !== undefined && typeof bridge.updateCard === 'function') {
  try {
    await bridge.updateCard(decisionCard.token, buildResolvedCard(cardJson, resultText))
    cardUpdated = true
  } catch (error) {
    logger?.warn?.(`card update failed: ${String(error)}`)
  }
}
if (!cardUpdated) {
  await replySafely(bridge, decisionMessageId ?? messageId, renderReceipt({
    action: '已答复', label, echo: resultText,
    next: decision === 'approve' ? '继续执行该命令' : '命令不会执行',
  }), relayKey('ac', `${requestId}:${decision}`))
}
```

- [ ] **Step 5: 接入 `src/index.js`**

- 导入 `createCardActionHandler`。
- `onEvent` 回调：
```js
onEvent: (event) => {
  if (event?.type === 'card.action.trigger') { cardActions?.(event); return }
  if (settleWaiter(event)) return
  if (inbound !== undefined) {
    Promise.resolve(inbound(event, undefined)).catch((error) => {
      logger.warn(`inbound handler failed: ${String(error)}`)
    })
  }
},
```
注意 `let cardActions` 需在 `bridge` 创建前声明（`let inbound` 附近），创建后：
```js
cardActions = createCardActionHandler({ waits, bridge, config: bridgeConfig, logger })
```
并在 `waitForAnswer` / `waitForApproval` 的 waiter 中补元数据：
- `waitForAnswer`: waiter 增加 `kind: 'question', questionId, optionCount`（参数从 questions 传入）。
- `waitForApproval`: waiter 增加 `kind: 'approval'`；`resolve` 中保留 `card: answer.card`：
```js
resolve: (answer) => {
  const text = answer !== null && typeof answer === 'object' ? answer.text : answer
  const value = String(text ?? '').trim()
  const decision = value === '1' ? 'approve' : value === '2' ? 'reject' : undefined
  const answerMessageId = answer !== null && typeof answer === 'object' ? answer.messageId : undefined
  const card = answer !== null && typeof answer === 'object' ? answer.card : undefined
  finish(decision === undefined ? undefined : { decision, messageId: answerMessageId, card })
},
```
- `withContent` 的 `sendCard` 需要被 index 的 bridge 暴露（Task 2 已做）。
- 确认 `settings.interactiveCards` 经 `normalizeSettings` 默认 true，bridge 收到 `bridgeConfig` 后会启动两个消费者。
- 注意现有 `settleWaiter` 在卡片回调事件中不会调用（已在 onEvent 提前分流）。

- [ ] **Step 6: 运行相关与全量测试并提交**

Run: `node test/cards.test.js; node test/card-actions.test.js; node test/questions.test.js; node test/approvals.test.js; node test/bridge.test.js; node test/content.test.js; node test/config.test.js; node test/plugin-lifecycle.test.js; node --check src/index.js`
Expected: 全部 PASS

```bash
git add src/questions.js src/approvals.js src/index.js test/questions.test.js test/approvals.test.js
git commit -m "feat: send interactive approval/question cards and handle callbacks"
```

---

### Task 5: 文档与模板同步

**Files:**
- Modify: `README.md`
- Modify: `docs/configuration.md`
- Modify: `docs/installation.md`
- Modify: `cordis.patch.yml`
- Modify: `test/docs-install.test.js`（如需断言新增步骤）
- Test: `test/config-normalize.test.js`

- [ ] **Step 1: 更新文档**
  - `README.md`：说明审批/单选提问发交互卡片按钮，文本引用回复仍可用；前置条件加入飞书后台「事件与回调 → 回调配置」订阅 `card.action.trigger`（需长连接、`im:message:readonly` 权限）。
  - `docs/configuration.md`：增加 `interactiveCards` 行（boolean，默认 true，关闭回退纯文本卡）；说明开启需要后台回调配置；更新字段计数说明；不要把“重启 DSH”写进 README/configuration（docs-install 测试会检查）。
  - `docs/installation.md`：第 3 节表格加一行「回调配置 | 开启并订阅 `card.action.trigger`（按钮交互需要，默认长连接）」；验证清单加一项 `lark-cli event status --json` 中 `active_consumers` 为 2（开启交互卡片时）；若没开回调配置，按钮不响应但文本回复可用。
  - `cordis.patch.yml`：字段计数文案更新（当前显示“其余 36 项”，新增 1 个字段后改为 37 项；实现时以 `Object.keys(Config.dict).length - 1` 核对数字），并加 `interactiveCards` 常用项注释。

- [ ] **Step 2: 更新/新增文档测试并验证**

Run: `node test/docs-install.test.js; node test/config-normalize.test.js; node test/docs.test.js`
Expected: PASS

- [ ] **Step 3: 提交**

```bash
git add README.md docs/configuration.md docs/installation.md cordis.patch.yml test/docs-install.test.js
git commit -m "docs: document interactive card setup and configuration"
```

---

### Task 6: 全量验证

**Files:**
- 无新代码；验证全部测试与语法。

- [ ] **Step 1: 语法检查**
```powershell
$files = @('client.js') + (Get-ChildItem src -File -Filter *.js | ForEach-Object FullName)
foreach ($f in $files) { node --check $f }
```
Expected: 全部 exit 0

- [ ] **Step 2: 全量测试**
```powershell
node --test "test/*.test.js"
```
Expected: 全部通过（环境相关的 2 个 skip 除外）。

- [ ] **Step 3: 真机验证说明**
提醒用户：在飞书开发者后台开启「事件与回调 → 回调配置」并订阅 `card.action.trigger`、确认 `im:message:readonly` 权限；重启后触发一个审批，点击「批准/拒绝」确认任务继续且卡片变为结果卡；再测一个单选提问点击选项；测文本兜底引用回复 `1`/`2` 仍有效。

- [ ] **Step 4: 提交与分支收尾**
按用户偏好合并回 `main` 并清理 worktree/branch（或按用户在收尾时选择）。
