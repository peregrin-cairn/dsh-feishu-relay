# dsh-feishu-relay 全面加固设计

日期：2026-12-15
状态：已批准

## 目标

基于只读审查报告，一次性修复 dsh-feishu-relay 的安全、生命周期、交互正确性、配置一致性与性能问题，并将 `src/index.js` 拆分为职责清晰的模块。

## 1. 授权与生命周期

- `createIdentityGate()` 改为可重置的 owner gate：`setOwner`、`setUnavailable`、`wait`。启动未完成时等待；不可用或登出时立即失败；重新登录后恢复。
- 身份 watcher 始终创建，包括启动时未登录的情况；之后登录自动恢复通道，无需重载插件。
- 登出时清空 `bridgeConfig.ownerOpenId`，发送立即失败，不再发往旧账号。
- 插件未就绪（未登录、锁冲突、通道未启动）时 `shouldHandle` 返回 `false`，请求交回原生流程。
- `withContent` 包装暴露 `restart`；`bridge` 用 generation 标识 handle，旧 handle 的 `done` 不再触发重试或覆盖状态。
- 身份 watcher 的 `tick()` 捕获 `onChange`/`onLost` 异常，并通过日志记录，避免 unhandledRejection。

## 2. 提问与审批交互

- 提问 native 分支返回 `gone` 时关闭 native 分支，继续等待飞书；与审批保持一致。
- 每个 wait attempt 使用独立 `AbortController`，竞速结束后主动 abort 清理 waiter 与定时器；审批同理。
- 未引用回复仅在有 pending 提问时生效，但 `/relay` 命令与 `!!` 前缀消息透传给 inbound，不被当作答案。
- `/relay stop` 支持引用某条通知解析目标会话；多会话时不再无法指定。
- 审批处理顺序调整为：查询参数 → `safeCommands` 自动放行 → 不可读参数的拒绝判断 → native 尝试 → 推飞书卡片。
- `turnStart` 在轮次状态结束时无条件清理；`errors` 在轮次结束或通知跳过时清理，`notifyOnTurnEnd=false` 时不累积错误。
- `setChatId('')` 真正清空已记录会话 id。

## 3. 配置契约

- `src/config.js` 的 `FIELDS` 作为默认值唯一来源；导出归一化函数，在 `apply` 入口填充默认值。
- 统一默认值：`backgroundChars: 200`、`approvalArgsChars: 800`、`webNoticeLimit: 200`。
- 空字符串按未设置处理：`cwd` 回落 `process.cwd()`，`stateDir` 回落 `$DSH_HOME/dsh-feishu-relay`，`larkCli` 回落自动探测。
- 显式 `0` 保留语义：`attachMaxFiles=0`、`attachMaxFileBytes=0`、`notifyDedupeMs=0`、`backgroundChars=0`、`questionTimeoutMs=0`、`fallbackDelayMs=0`、`docRollAfterSections=0`。
- 删除未使用配置与死代码：`newSessionPreset`、`summaryChars`、`attachExcerptChars` 与 `excerptOf`。

## 4. 文档与会话读取重构

- 抽取 `src/doc-publisher.js`：负责文档记录选择、可用 token 复用、失败时按标题搜索回退、每会话串行写入、创建后获取锚点；有新 token 时跳过 `docs +search`。
- 抽取 `src/session-reader.js`：统一事件页读取，提供 `readTurn`、`readBackground`、`progressOf`、`lookupArgs`、`deliverables`；同一会话短时间内的重复读取复用短 TTL 缓存。
- 抽取 `src/relay-command.js`：`/relay` 命令注册逻辑。
- `src/index.js` 只负责装配、事件订阅与生命周期。
- session 文档小节标题保留 `YYYY-MM-DD HH:MM:SS` 完整时间戳。
- `notifier` 写入通知记录改为单次 state 写入。
- 日志器缓存目录状态与近似文件大小，减少每行 `mkdirSync`/`statSync` 开销。

## 5. 网页端与安全

- `client.js` 保留服务端下发的 `webPollMs` 与 `webToastMs`；轮询请求单飞并带超时；仅存在待回复项时每秒更新倒计时。
- 附件解析使用 `realpath`，拒绝指向工作区外的符号链接；bridge 限制 stderr/stdout 缓冲上限。
- 修复 Markdown 围栏处理仅识别反引号的问题，统一 `formatDuration`。

## 6. 文档与测试

- 同步 README、docs/configuration.md、cordis.patch.yml 中的默认值、字段数量与行为描述。
- 更新受影响的旧测试（如文档标题日期），新增覆盖：owner gate、restart 代际、提问 gone、配置默认值与零值、文档 publisher 缓存与标题、/relay stop 引用、client 轮询配置、通知清理、附件 symlink 防护。
- 验证：全部单测、语法检查；说明沙箱下无法运行子进程测试的限制。

## 非目标

- 不改变飞书消息前缀/字段词汇等对外格式约定。
- 不新增远程建会话等新功能。
- 不升级插件版本号或发布索引。
