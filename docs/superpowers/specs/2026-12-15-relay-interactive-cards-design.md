# dsh-feishu-relay 交互卡片设计

日期：2026-12-15
状态：已批准（待用户复核落盘规格）

## 目标

把审批与提问从“引用回复文本序号”升级为飞书交互卡片按钮/表单，同时保留原有引用回复路径作为兜底。首版范围：审批按钮（批准/拒绝）+ 单选提问按钮；后续补充多选提问表单（勾选框 + 提交按钮）。选项过多或自由输入的提问继续使用纯文本卡。

## 前置条件

- 飞书开发者后台已为应用开启「事件与回调 → 回调配置」并订阅 `card.action.trigger`；插件无法预检该控制台开关。
- 应用具备 `im:message:readonly` 权限（回调事件自动读取卡片内容需要）。
- 实际调用依赖 lark-cli 提供的交互卡片发送与回调更新能力（已确认 CLI 支持）。

## 配置

- 新增 `interactiveCards: boolean`，默认 `true`。
- 关闭（`false`）时恢复现有纯文本卡与引用回复流程，不启动卡片回调消费者。
- 配置文档、模板注释字段计数同步更新。

## 行为

### 审批卡

- 卡片头部沿用 `【审批 · 需你确认】` 与会话标签；正文保留命令（`approvalArgsChars` 截断）与风险；底部提供「批准（仅本次）」和「拒绝」两个按钮。
- 保留一行文本提示：按钮无反应时可引用回复 `1` 批准 / `2` 拒绝。
- 点击按钮等同对应文字回复，批准返回 `allowed-once`，拒绝返回 `rejected`。

### 单选与多选提问卡

- 条件：选项数 > 0 且选项数 `<= 6`，且 `interactiveCards` 开启；单选发选项按钮，多选发 `form` 内 `checker` 勾选框 + 「提交选择」按钮。
- 每个选项渲染为一个按钮，按钮文案取选项 label（避免超过按钮长度上限，过长截断）；问题、简短背景、回复提示与详情链接沿用现有文本卡规则。
- 无选项、超过 6 个选项或需要自由输入的提问，继续使用现有纯文本卡；用户仍可引用/直接回复文字给出自定义答案。

### 其他消息

- 轮次通知、回执、总览、进度、值守通知本轮不改为交互卡片。

## 回调事件与安全

- 新增第二个事件消费者：`lark-cli event consume card.action.trigger --as bot`，与现有 `im.message.receive_v1` 并行，共用 bus daemon；各自独立 ready 标记、失败退避重试与代际隔离；`stop()` / `restart()` 同时管理两个消费者。
- 回调校验：
  - 仅接受 `event.type === 'card.action.trigger'`；
  - 仅接受 `operator_id === ownerOpenId`；
  - 用 `event_id` 去重（进程内有限容量 Set，例如保留最近 500 个 id；重启后旧回调因无 waiter 自然被忽略）；
  - `action_value` 解析后必须带 `kind: 'dsh-feishu-relay'` 与已知 `requestId`，并校验 `questionId`（如存在）与当前 waiter 一致。
- 匹配：按 `message_id` 在 `waits` 中匹配 waiter；沿用“引用旧卡”判断，`currentMessageId` 不一致时视为旧卡，不误答当前题。
- 结算：将按钮动作合成为现有回答格式（审批 `1`/`2`，提问选项 label），复用现有 `parseReply`、审批决策解析、回执与状态更新逻辑。
- 过期、重复、未知卡片回调：静默忽略并记录日志，不产生额外聊天消息。

## 卡片更新与回执

- 卡片发出后记录 `message_id`；回调事件把 `token` 随回答载荷传给 responder，由 responder 用原始卡片 JSON 构造结果卡，调用 `lark-cli api POST /open-apis/interactive/v1/card/update --as bot --data @<临时文件>` 更新（去掉按钮，追加“已批准/已拒绝/已选择…”）。
- 采用 Card 2.0（无需 `card.open_ids`）；token 30 分钟内最多更新 2 次，只在结算时更新一次。
- 更新失败或 token 不可用：记录日志，退回现有文本回执（回复到卡片消息下）。
- 卡片更新是尽力而为，不阻塞任务继续，也不改变已结算结果。
- 使用临时文件传递 `--data` 以规避 Windows 命令行长度限制；临时文件写入系统临时目录并在用后清理。
- bridge 的 `isReady()` 在启用 `interactiveCards` 时要求文本与卡片回调两个消费者都 ready；任一未就绪即视为通道未完全就绪（网页状态条显示降级）。

## 数据流与模块

- 新增 `src/cards.js`（纯函数）：
  - `buildApprovalCard({ label, command, risk, argsChars, action })`
  - `buildQuestionCard({ label, header, question, detail, context, options, docUrl, action })`
  - `buildResolvedCard({ base, resultText })`
  - `buildActionValue({ action, requestId, questionId, optionIndex, decision })`
  - `parseActionValue(raw)` 校验并返回动作描述
- `src/bridge.js`：多消费者管理；新增 `sendCard(cardJson, key)`、`updateCard(token, cardJson)`；事件回调区分文本消息与卡片回调。
- `src/index.js`：
  - 卡片回调入口 `onCardAction(event)`：校验、去重、匹配 waiter、结算、触发卡片更新。
  - 等待器记录增加卡片元数据（messageId/token 来源）；回答/审批载荷携带卡片来源，用于回执分流。
- `src/questions.js` / `src/approvals.js`：满足条件时通过 `sendCard` 发送交互卡；按钮回答走现有结算逻辑，成功后更新卡片替代文本回执，失败回退文本回执。
- `src/content.js`：包装层转发 `sendCard` 与 `updateCard`；发送交互卡片后仍对卡片里的可读文本执行文件引用扫描与附件补发（保持现有提问/审批卡片附带工作区文件的行为）。
- 文本路径保持原样，测试与旧行为不回归。

## 测试计划

- `cards.test.js`：审批卡/提问卡 JSON 结构、按钮 action value 往返解析、内容截断、Card 2.0 约束、结果卡去按钮。
- 回调处理测试：owner 过滤、event_id 去重、旧卡/过期/未知请求忽略、审批按钮与提问按钮正确结算、卡片更新调用与失败回退文本回执。
- `bridge.test.js`：双消费者启动、各自 ready、重启代际隔离、stop 同时停止、卡片发送/更新命令参数。
- 现有 `questions.test.js` / `approvals.test.js` 补充交互卡发送与文本兜底分支。
- 配置测试：`interactiveCards` 默认值与关闭行为。
- 文档测试：安装文档包含回调配置步骤，字段计数正确。

## 非目标

- 自由输入表单卡片。
- 卡片按钮的二次确认弹窗（后续可加）。
- 进度卡原地刷新、轮次通知卡片化。
- 通道抽象、`/relay doctor`、outbox 等第 2/3 节方向。
- 升级版本号与发布（另行执行）。
