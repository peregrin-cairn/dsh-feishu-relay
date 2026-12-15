# dsh-feishu-relay 全面加固 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一次性修复 dsh-feishu-relay 的授权、生命周期、交互、配置、性能与文档问题，并拆分 `src/index.js`。

**Architecture:** 保持现有纯函数模块（format/docs/summarize/parse/bridge/state）的依赖方向；新增 `doc-publisher.js`、`session-reader.js`、`relay-command.js` 三个装配型模块，由 `src/index.js` 只做依赖接线。配置由 `config.js` 统一归一化，授权由可重置 owner gate 驱动。

**Tech Stack:** Node ESM、node:test、DSH Cordis 插件 API、lark-cli 子进程、浏览器端 React 模块加载器。

**Spec:** `docs/superpowers/specs/2026-12-15-relay-hardening-design.md`

## Global Constraints

- 不改飞书消息前缀与字段词汇（【值守】【提问】【审批】【完成】【失败】【回执】【总览】【进度】）。
- 不新增远程建会话功能。
- 不升级 `package.json` 版本号或 `index.json`。
- 所有新逻辑有单测；不引入第三方依赖。
- 代码保持无分号风格与现有中文消息文案。

---

### Task 1: 配置归一化与默认值统一

**Files:**
- Modify: `src/config.js`
- Modify: `test/config.test.js`
- Test: `test/config-normalize.test.js`（新增）

**Interfaces:**
- Produces: `normalizeSettings(raw)` 返回展开默认值后的对象；数字零值保留；`newSessionPreset`、`summaryChars`、`attachExcerptChars` 从 `FIELDS` 移除。

- [ ] **Step 1: 写失败测试** `test/config-normalize.test.js`

```js
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSettings } from '../src/config.js'

test('空配置补齐默认值', () => {
  const s = normalizeSettings({})
  assert.equal(s.backgroundChars, 200)
  assert.equal(s.approvalArgsChars, 800)
  assert.equal(s.webNoticeLimit, 200)
  assert.equal(s.attachMaxFiles, 3)
  assert.equal(s.bridgeUnwatched, true)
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
  assert.equal('summaryChars' in normalizeSettings({}), false)
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node test/config-normalize.test.js`
Expected: FAIL `normalizeSettings is not a function`

- [ ] **Step 3: 实现**

在 `src/config.js`：
- 删除 `newSessionPreset`、`summaryChars`、`attachExcerptChars` 字段。
- 添加：

```js
const STRING_DEFAULT = ''
function defaultValueOf(node) {
  if (node.type === 'string' || node.type === 'union') return node.meta.default ?? STRING_DEFAULT
  if (node.type === 'array') return []
  return node.meta.default
}
export function normalizeSettings(raw = {}) {
  const input = isPlainObject(raw) ? raw : {}
  const value = { ...input }
  for (const [key, node] of Object.entries(FIELDS)) {
    if (value[key] === undefined || value[key] === null) value[key] = defaultValueOf(node)
  }
  return value
}
```

- [ ] **Step 4: 运行测试通过**

Run: `node test/config-normalize.test.js; node test/config.test.js`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/config.js test/config.test.js test/config-normalize.test.js
git commit -m "feat: normalize plugin config with explicit zero semantics"
```

---

### Task 2: 可重置 owner gate 与身份 watcher 异常兜底

**Files:**
- Modify: `src/identity.js`
- Modify: `test/identity.test.js`

**Interfaces:**
- Produces: `createIdentityGate()` 返回 `{ wait(), setOwner(owner), setUnavailable(reason), get owner(), get available() }`。
- Produces: `createSignInWatcher` 的 `tick()` 不再向外抛异常，回调抛错被吞并记录并通过返回值 `{kind:'error'}` 暴露。

- [ ] **Step 1: 写失败测试**（追加到 `test/identity.test.js`）

```js
test('gate 初始等待、设置 owner 后 resolve，登出后立即 reject，重新登录后恢复', async () => {
  const gate = createIdentityGate()
  let settled
  const pending = gate.wait().then((owner) => { settled = owner })
  gate.setOwner(signedIn('ou_a'))
  await pending
  assert.equal(settled.openId, 'ou_a')
  gate.setUnavailable('signed out')
  await assert.rejects(() => gate.wait(), /signed out/)
  gate.setOwner(signedIn('ou_b'))
  assert.equal((await gate.wait()).openId, 'ou_b')
})

test('watcher 的 onChange 抛错不会让 tick reject', async () => {
  const watcher = createSignInWatcher({
    readOwner: async () => signedIn('ou_b'),
    onChange: () => { throw new Error('boom') },
    timers: { set: () => 1, clear: () => {} },
  })
  watcher.seed(signedIn('ou_a'))
  const out = await watcher.tick()
  assert.equal(out.kind, 'error')
})
```

- [ ] **Step 2: 运行确认失败**

Run: `node test/identity.test.js`
Expected: FAIL `createIdentityGate is not exported` / `tick` rejects

- [ ] **Step 3: 实现**

`src/identity.js` 替换 `createIdentityGate`：

```js
export function createIdentityGate() {
  let owner
  let failure
  const waiters = []
  const flush = () => {
    while (waiters.length > 0) {
      const waiter = waiters.shift()
      if (owner !== undefined) waiter.resolve(owner)
      else waiter.reject(new Error(failure ?? 'identity unavailable'))
    }
  }
  return {
    wait() {
      if (owner !== undefined) return Promise.resolve(owner)
      if (failure !== undefined) return Promise.reject(new Error(failure))
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
    },
    setOwner(next) { owner = next; failure = undefined; flush() },
    setUnavailable(reason) { owner = undefined; failure = String(reason ?? 'identity unavailable'); flush() },
    get owner() { return owner },
  }
}
```

`createSignInWatcher` 的 `tick()` 用 try/catch 包裹 `onChange/onLost`，异常时返回 `{ kind: 'error', error }` 并记录（不更新 current 的失败回调由调用方处理）；`start()` 的定时器回调改为 `void tick().catch(() => {})`。

- [ ] **Step 4: 运行测试通过并提交**

Run: `node test/identity.test.js`
Expected: PASS

```bash
git add src/identity.js test/identity.test.js
git commit -m "fix: make identity gate resettable and watcher resilient"
```

---

### Task 3: bridge 代际隔离、缓冲上限与内容包装层

**Files:**
- Modify: `src/bridge.js`
- Modify: `src/content.js`
- Modify: `test/bridge.test.js`
- Modify: `test/content.test.js`

**Interfaces:**
- Produces: `withContent` 转发 `restart()`；`bridge.restart()` 仅在当前代 handle 退出时重试。
- Produces: `bridge` 限制 stderr/stdout 缓冲。

- [ ] **Step 1: 写失败测试**

追加 `test/bridge.test.js`：

```js
test('restart 后旧 handle 结束不会再次 spawn', async () => {
  const spawned = []
  const resolvers = []
  const subprocess = {
    spawn: () => {
      spawned.push(1)
      const done = new Promise((resolve) => resolvers.push(resolve))
      return { stdout: { on: () => {} }, stderr: { on: () => {} }, terminate: () => {}, done }
    },
  }
  const bridge = createFeishuBridge({ subprocess, config: { larkCli: 'lark-cli', ownerOpenId: 'ou_example' } })
  bridge.start()
  bridge.restart()
  resolvers[0]({ exitCode: 1 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(spawned.length, 2)
  bridge.stop()
})
```

追加 `test/content.test.js`：

```js
test('包装层转发 restart', () => {
  let restarted = 0
  const wrapped = withContent({ ready: true, isReady: () => true, start() {}, stop() {}, restart() { restarted += 1 }, send: async () => ({}), reply: async () => ({}), sendFile: async () => ({}), sendMarkdown: async () => ({}) }, { cwd: '.', attach: false })
  wrapped.restart()
  assert.equal(restarted, 1)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `node test/bridge.test.js; node test/content.test.js`
Expected: FAIL（旧 handle 再次 spawn / restart 不是函数）

- [ ] **Step 3: 实现**

`src/bridge.js`：
- 增加 `let generation = 0`、`const MAX_STDERR = 8192`、`const MAX_STDOUT_BUFFER = 4 * 1024 * 1024`。
- `spawnConsumer()` 开头 `const myGen = ++generation`；用局部 `const child = subprocess.spawn(...)`，`handle = child`；`done` 回调开头 `if (myGen !== generation) return`；重试定时器回调也检查 `myGen === generation`。
- stderr 赋值 `stderr = (stderr + chunk.toString()).slice(-MAX_STDERR)`；stdout 若 `buffer.length > MAX_STDOUT_BUFFER` 截尾。
- `restart()`：`stopping = true; generation += 1; clearTimeout(timer); handle?.terminate(); handle = undefined; stopping = false; failures = 0; windowStart = Date.now(); ready = false; spawnConsumer()`。
- `stop()`：`stopping = true; generation += 1; clearTimeout(timer); handle?.terminate(); handle = undefined; ready = false`。
- `start()`：若已有 handle 或重试 timer 则直接返回，否则 `stopping = false; spawnConsumer()`。

`src/content.js`：
- 删除 `excerptOf` 导入与 `void excerptChars`，`attach` 配置保留。
- 返回对象补 `restart() { return bridge.restart?.() }`。
- `deliverReferenced` 中不再发送摘录（只发 attached）。

- [ ] **Step 4: 运行测试通过并提交**

Run: `node test/bridge.test.js; node test/content.test.js`
Expected: PASS

```bash
git add src/bridge.js src/content.js test/bridge.test.js test/content.test.js
git commit -m "fix: generation-safe bridge restart and forwarding wrapper"
```

---

### Task 4: 提问/审批/命令/通知的交互与清理修复

**Files:**
- Modify: `src/questions.js`
- Modify: `src/approvals.js`
- Modify: `src/commands.js`
- Modify: `src/notifier.js`
- Modify: `src/state.js`（清空 chatId）
- Modify: `test/questions.test.js`
- Modify: `test/approvals.test.js`
- Modify: `test/commands.test.js`
- Modify: `test/notifier.test.js`

**Interfaces:**
- `questions` 在 native `gone` 后走纯飞书等待；attempt abort 清理 waiter。
- `approvals` 在 native 前完成 safe/unknown 判断。
- `/relay stop` 可用 `event.reply_to` 定位会话。
- `notifier.handleStatus` 始终清理 error 与不再依赖 `compose` 清理状态。

- [ ] **Step 1: 写失败测试**

`test/questions.test.js` 追加：

```js
test('native gone 时继续等飞书而不是立即失败', async () => {
  const responder = createQuestionResponder({
    shouldHandle: () => true,
    bridge: { send: async () => ({ data: { message_id: 'om_1' } }), reply: async () => ({}) },
    state: store(),
    config: {},
    waitForAnswer: async () => '1',
    beginNative: () => Promise.resolve(undefined).then(() => ({ kind: 'gone' })),
    firstOfNative: async () => ({ kind: 'gone' }),
  })
  const out = await responder({ agent: { session: { id: 's1' } }, questions: [{ id: 'q', options: [{ label: '甲' }] }] }, async () => 'x')
  assert.deepEqual(out, { answers: [{ id: 'q', selected: ['甲'] }] })
})
```

`test/approvals.test.js` 追加：

```js
test('safeCommands 命中时不启动 native 回答器', async () => {
  let nativeCalls = 0
  const responder = createApprovalResponder({
    shouldHandle: () => true,
    bridge: { send: async () => ({ data: { message_id: 'om_1' } }) },
    state: store(),
    config: { safeCommands: ['git status'] },
    lookupArgs: async () => '{"command":"git status"}',
    beginNative: () => { nativeCalls += 1; return Promise.resolve('allowed-once') },
    firstOfNative: async () => ({ kind: 'native', value: 'allowed-once' }),
    waitForApproval: async () => 'reject',
  })
  assert.equal(await responder({ agent, toolName: 'pwsh', callId: 'c1' }, async () => 'ask'), 'allowed-once')
  assert.equal(nativeCalls, 0)
})
```

`test/commands.test.js` 追加：

```js
test('/relay stop 引用通知时停止对应值守会话', async () => {
  const stopped = []
  const state = makeState()
  await state.putRequest({ requestId: 'r1', sessionId: 's1', kind: 'question', feishuMessageIds: ['om_q1'] })
  const inbound = createInbound({
    ...base(), state, bridge: { reply: async () => {} },
    prompt: async () => {},
    running: () => ['s1', 's2'],
    stop: async (id) => { stopped.push(id); return true },
  })
  await inbound(event({ content: '/relay stop', reply_to: 'om_q1' }), undefined)
  assert.deepEqual(stopped, ['s1'])
})
```

- [ ] **Step 2: 运行确认失败**

Run: `node test/questions.test.js; node test/approvals.test.js; node test/commands.test.js`
Expected: FAIL

- [ ] **Step 3: 实现**

`src/questions.js`：
- 定义 `nativeUsable = native !== undefined`；`firstOfNative` 返回 `gone` 时 `nativeUsable = false`。
- `raceNative` 只在 `nativeUsable` 时与 native 竞速，否则 `await promise`。
- 每个 attempt 创建 `const attemptAbort = new AbortController()`，把 `request.signal` 的 abort 转发给它，传给 `waitForAnswer`；在 race 结果处理后的 `finally` 调用 `attemptAbort.abort()`（只在本次 attempt 结束时），注意 native 胜出分支返回前也会触发清理。
- 错误路径 success/failed 行为不变。

`src/approvals.js`：
- 将 `lookupArgs`、`matchesSafeCommand`、不可读参数判断移到 `beginNative` 之前。
- native 处理保留 `nativeUsable` 逻辑。
- 飞书等待使用 `const waitAbort = new AbortController()` 并关联 `req.signal`；`raceNative` 结束后在 finally 中 abort 清理 waiter（在返回前处理结果）。
- 保持所有现有返回值和回执行为。

`src/commands.js`：
- `/relay stop` 分支先解析 `const quoted = target ?? await resolveByReply(event, state)`；若有 `quoted?.sessionId` 且 `running().includes(sessionId)`，直接 `stop(sessionId)` 并回执；否则沿用 `stopRunning`。
- `/relay progress` 也可在有 quoted 时定向该会话（保持现有返回格式）。

`src/notifier.js`：
- `handleStatus(sessionId, isRunning)` 在 `!isRunning` 时先 `const error = errors.get(id); errors.delete(id)` 再决定是否跳过；把这些参数传给 `flush(id, error)`。
- `flush` 接收 `error`，不再从 Map 删除；写入请求改为单次：
```js
await state.putRequest({ requestId, sessionId, kind: 'notify', feishuMessageIds: [messageId], state: 'done' })
```
- `handleError` 在 `config.notifyOnTurnEnd === false` 时直接返回；否则存入 errors。
- 跳过路径也保证 errors 被清理。

`src/state.js`：
- `setChatId(value)` 改为允许清空：`const next = String(value ?? '').trim(); if (next === data.chatId) return; data.chatId = next; await store.save()`。

- [ ] **Step 4: 运行测试通过并提交**

Run: `node test/questions.test.js; node test/approvals.test.js; node test/commands.test.js; node test/notifier.test.js; node test/state.test.js`
Expected: PASS

```bash
git add src/questions.js src/approvals.js src/commands.js src/notifier.js src/state.js test
git commit -m "fix: interaction edge cases, waiter cleanup and state clearing"
```

---

### Task 5: 附件 realpath 校验与死代码清理

**Files:**
- Modify: `src/attachments.js`
- Modify: `test/attachments.test.js`

**Interfaces:**
- `findWorkspaceFiles` 拒绝工作区 symlink 指向外部；移除 `excerptOf` 导出或改为安全实现并移除测试中的摘录用例（选择移除该未使用功能）。

- [ ] **Step 1: 写失败测试**

在 `test/attachments.test.js` 用 `symlinkSync` 创建 `link.md -> ../outside.md`（Windows 若权限失败可跳过该测试），断言 `findWorkspaceFiles('`link.md`', root)` 不包含该文件。并把 excerptOf 两个测试删除/改为不引用。

- [ ] **Step 2: 运行确认失败**

Run: `node test/attachments.test.js`

- [ ] **Step 3: 实现**

```js
import { existsSync, realpathSync, statSync } from 'node:fs'
// 在循环中：
let realRoot
try { realRoot = realpathSync(cwd) } catch { realRoot = resolve(cwd) }
// 每个候选：
let realFile
try { realFile = realpathSync(absolute) } catch { continue }
const insideReal = relative(realRoot, realFile)
if (insideReal === '' || insideReal.startsWith('..') || isAbsolute(insideReal)) continue
```
删除 `excerptOf`、`EXCERPT_CHARS` 与 `ATTACHMENT_LIMITS.EXCERPT_CHARS`，更新测试。

- [ ] **Step 4: 运行测试通过并提交**

Run: `node test/attachments.test.js`
Expected: PASS

```bash
git add src/attachments.js test/attachments.test.js
git commit -m "fix: confine attachments with realpath and drop unused excerpt code"
```

---

### Task 6: 文档标题日期、doc-publisher 与 session-reader 抽取

**Files:**
- Modify: `src/docs.js`
- Create: `src/doc-publisher.js`
- Create: `src/session-reader.js`
- Modify: `src/index.js`
- Modify: `test/docs.test.js`
- Create: `test/doc-publisher.test.js`

**Interfaces:**
- `sectionMarkdown({ at: 'YYYY-MM-DD HH:MM:SS', ... })` 输出 `## YYYY-MM-DD HH:MM:SS`。
- `createDocPublisher({ state, bridge, config, logger })` → `{ ensureSessionDoc, ensureQuestionDoc }`。
- `createSessionReader({ sessionsApi, signal })` → `{ readTurn, readBackground, progressOf, lookupArgs, deliverables }`，内部 `readEvents(sessionId, maxMessages)` 带 300ms TTL 缓存（按 sessionId+maxMessages 取较大值复用）。
- `createRelayCommand({ state, notices, bridge, sessionLookup, announceWatchChange, settings, commandCtx })` 或从 index 移出 `/relay` 处理函数。

- [ ] **Step 1: 写失败测试**

`test/docs.test.js` 更新：

```js
test('session 小节标题保留完整日期时间', () => {
  const section = sectionMarkdown({ at: '2026-12-06 15:30:42', body: '正文。' })
  assert.equal(section.split('\n')[0], '## 2026-12-06 15:30:42')
})
```

新增 `test/doc-publisher.test.js`：

```js
test('有可用 token 时不再调用 docs +search', async () => {
  const calls = []
  const state = {
    getDoc: async () => ({ token: 'doc_1', url: 'https://feishu.cn/docx/doc_1', sections: 1 }),
    setDoc: async () => {},
    snapshot: () => ({ requests: {} }),
  }
  const bridge = { runCli: async (args) => { calls.push(args); return { data: {} } } }
  const publisher = createDocPublisher({ state, bridge, config: { docRollAfterSections: 200 }, logger: {} })
  await publisher.ensureSessionDoc('s1', 'T', { points: [], todo: undefined }, 'body', {})
  assert.equal(calls.some(args => args[1] === '+search'), false)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `node test/docs.test.js; node test/doc-publisher.test.js`

- [ ] **Step 3: 实现**

`src/docs.js`：
- `sectionMarkdown` 首行改为 ``const lines = [`## ${oneLine(at)}`]``（保留日期；当 at 为空时输出 `##` 可保留旧行为）。
- `publishTurnSection` 创建文档成功后，同样调用 `anchorOf(ref.url, clockOfSection(section), ref.token)` 获取锚点。
- 统一 `formatDuration`：从 `src/format.js` 导出，`src/docs.js` 删除重复实现并导入。
- 抽出围栏辅助函数 `walkFences`/`fenceMarker` 供 `countRounds`、`demoteHeadings`、`alignHeadings`、`mapProse`、`trimLongFences` 共用，支持 ``` 与 ~~~ 配对（关闭字符相同且长度不短于开启）。
- `trimLongFences` 纳入共用围栏判定。

`src/doc-publisher.js`：实现 `createDocPublisher`：
- 以 `locks = new Map()` 按 sessionId 串行执行 `enqueue(id, fn)`。
- 解析文档：先读 `state.getDoc(key)`；`roll = shouldRoll(record.sections, budget)`；若 `!roll && record?.token` 直接复用（跳过 `findDocByTitle`）；否则调用 `findDailyDoc(title)`（内部用 `bridge.runCli(buildSearchArgs(...))` + `pickDocByTitle`）；无记录且无搜索结果时传 `docToken: undefined` 让 `publishTurnSection` 创建。
- 创建/更新失败时记录日志；若使用了缓存 token 且 `published.appended === false`，清理状态后按标题搜索并重试一次 `publishTurnSection`，仍失败则返回 undefined/无链接。
- 保存 `{date, part, sections, token, url}`；`reusable` 时 sections = record.sections + 1，新建/搜索接管时 sections = 1（与现有语义保持）。
- 导出 `ensureSessionDoc`、`ensureQuestionDoc`，保留 `questionDoc === false` 短路。

`src/session-reader.js`：把 `readTurn`、`readBackground`、`progressOf`、`lookupArgs`、`deliverables` 从 index 移出；`deliverables` 使用 `config.attachFiles`、`config.attachMaxFiles`、`config.attachMaxFileBytes`（尊重 0 值，不再硬编码上限 3）；内部事件缓存 300ms；`readTurn`、`readBackground`、`progressOf` 复用同一实现。

`src/relay-command.js`：移出 `/relay` 命令处理函数（on/off/status/test），接受 `{state, notices, bridge, labelOf, announceWatchChange, settings}` 返回 handler。

`src/index.js`：使用新模块，删除重复的实现；保持在 apply 中装配提问/审批 responder、notifier、web 路由、事件订阅。

- [ ] **Step 4: 运行测试通过并提交**

Run: `node test/docs.test.js; node test/doc-publisher.test.js; node test/doc-session.test.js`
Expected: PASS

```bash
git add src/docs.js src/doc-publisher.js src/session-reader.js src/relay-command.js src/index.js test/docs.test.js test/doc-publisher.test.js
git commit -m "refactor: split doc publisher, session reader and relay command"
```

---

### Task 7: index 生命周期修复、日志与 state 性能、client 轮询

**Files:**
- Modify: `src/index.js`
- Modify: `src/state.js`
- Modify: `client.js`
- Modify: `test/client.test.js`
- Modify: `test/notices.test.js`（按需）
- Modify: `src/notifier.js`（如未在 Task 4 完成）

**Interfaces:**
- `apply` 入口：`const normalized = normalizeSettings(config)`；`const workdir = normalized.cwd || process.cwd()`；`const stateDir = normalized.stateDir || join(DSH_HOME, 'dsh-feishu-relay')`。
- 未就绪（lock/owner）时 `shouldHandle` 返回 false；owner gate 替换旧 `identity.promise`；watcher 始终创建。
- 日志器缓存 `dirReady` 与近似字节数。
- `state` prune 使用注入的 `now`。
- client 保留 `webPollMs`/`webToastMs`，轮询单飞 + AbortController 超时；StatusPill 仅在 `waiting.length > 0` 时每秒 tick。

- [ ] **Step 1: 写失败测试/静态断言**

`test/client.test.js` 增加：

```js
test('client 保留服务端配置并具备单飞与超时守卫', () => {
  assert.match(source, /webPollMs:\s*Number\(body\?\.webPollMs\)/)
  assert.match(source, /webToastMs:\s*Number\(body\?\.webToastMs\)/)
  assert.match(source, /AbortController/)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `node test/client.test.js`
Expected: FAIL

- [ ] **Step 3: 实现**

`src/index.js`：
- `const settings = normalizeSettings(config)`；`cwd`/`stateDir` 空串兜底。
- 删除 `identity.promise` 用法，改用 `createIdentityGate()`；`whenReady: () => gate.wait()`。
- effect 启动：
  - `ready = false` 初始；加载 state/acquireLock 失败时 `gate.setUnavailable(error)`、记录日志、`ready` 保持 false。
  - `resolveOwner` 无 owner：`gate.setUnavailable(owner.reason)`；仍创建 watcher（`seed` 为 undefined），不 return 到底，保证后续登录恢复。
  - owner 有效：`gate.setOwner(owner)`、`bridgeConfig.ownerOpenId = owner.openId`、`ready = true`、恢复 notices、`bridge.start()`、`seed(owner)`、`watching.start()`。
  - onChange：`gate.setOwner(change.owner)`、`bridgeConfig.ownerOpenId = change.owner.openId`、清 chatId、`bridge.restart()`（若尚未 start 用 `bridge.start()` 即可，`ready` 在首次 start 后为 true）。
  - onLost：`gate.setUnavailable(change.reason)`、`bridgeConfig.ownerOpenId = ''`、`bridge.stop()`、`ready = false`。
- `shouldHandle` 开头 `if (!ready) return false`。
- watcher 回调加 try/catch 或依赖 Task 2 的 watcher 兜底。
- `announceWatchChange` 等发送路径对错误处理保持。
- `notifier` 状态处理：`api-session/status` 订阅里在 `!running` 时 `const pending = notifier.handleStatus(id, running)` 后用 `.finally(() => turnStart.delete(id))`，`running=true` 时设置 `turnStart`。
- 所有 `void promise` 补 `.catch`：settleWaiter 的 `bridge.reply`、inbound、sweep 的 `state.setRequestState`、定时刷新等。
- 日志器：`let dirReady = false; let bytes = 0;` 首次写入 mkdir 并 `statSync` 取初始大小；之后累加字节，超过 1MB 时 rename 并重置 bytes，避免每行 mkdir/stat。
- web 路由与巡检实现保留，接线到 `createDocPublisher`/`createSessionReader`/`createRelayCommand`。

`client.js`：
- `next` 增加 `webPollMs`、`webToastMs`（保留服务端值）。
- store 的 `refresh` 改为单飞：
```js
let active = null
async function refresh() {
  if (disposed) return
  if (active !== null) return active
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10000)
  active = (async () => {
    try {
      const response = await fetch(ROUTE, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: controller.signal })
      ...
    } catch { failures += 1; if (failingSince === 0) failingSince = Date.now(); emit() }
  })().finally(() => { clearTimeout(timeout); active = null })
  return active
}
```
- StatusPill 的 1s tick effect 用 `const needsTick = waiting.length > 0` 控制；无待回复时只随 store emit 更新。
- `schedule()` 保持从 `data.webPollMs` 读取延迟。

`src/state.js`：`pruneRequests(data, keepMs, now)` / `pruneOutbound(data, maxAgeMs, now)` 使用注入 `now`；save 调用传入。

- [ ] **Step 4: 运行测试通过并提交**

Run: `node test/client.test.js; node test/state.test.js; node test/notifier.test.js; node test/notices.test.js`
Expected: PASS

```bash
git add src/index.js src/state.js client.js test/client.test.js
git commit -m "fix: lifecycle readiness, logging/state perf and client polling"
```

---

### Task 8: 文档同步与全量验证

**Files:**
- Modify: `README.md`
- Modify: `docs/configuration.md`
- Modify: `cordis.patch.yml`

- [ ] **Step 1: 更新文档**
  - 默认值统一为：`backgroundChars=200`、`approvalArgsChars=800`、`webNoticeLimit=200`。
  - 删除 `summaryChars`、`newSessionPreset`、`attachExcerptChars` 的配置说明与省流量配方引用。
  - 修正 README：结论/要点字数上限（40/60）、轮次结束附件行为、读不到审批参数的条件、文档标题日期、`webPollMs/webToastMs` 生效、字段数量（按最终 FIELDS 数量写“其余 N 项”）。
  - `larkCli` 显式不可执行时插件保持 idle（不是退出）。
  - `docs/configuration.md` 取值约定写“校验拒绝/未知旧字段保留”，删除不存在的摘录说明。

- [ ] **Step 2: 全量验证**

Run:
```powershell
node --check (Get-ChildItem -Recurse -File -Include *.js,*.mjs | ForEach-Object FullName)
foreach ($f in Get-ChildItem test/*.test.js) { node $f.FullName }
```
Expected: 语法全绿；除沙箱导致 `test/index.test.js` 子进程用例 EPERM 外全部 PASS；在报告中注明。

- [ ] **Step 3: 提交**

```bash
git add README.md docs/configuration.md cordis.patch.yml
git commit -m "docs: align configuration, defaults and behavior with implementation"
```
