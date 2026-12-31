# dsh-feishu-relay 配置说明

插件：`dsh-feishu-relay`
配置位置：`dsh-feishu-relay/cordis.patch.yml`（插件自带默认值），或在 profile 的 `cordis.patch.yml` 里用同名行覆盖。

配置有两种改法：

- **插件页即时设置**：打开 **设置 → 插件 → `dsh-feishu-relay` → 设置页签 → 包含的组件 → `dsh-feishu-relay` 行的「配置」**。下面列出的 16 项可以直接改，点「保存」后由 Host 校验并立即生效，无需重启插件。
- **配置文件**：其余字段写在 profile 的 `cordis.patch.yml` 里，改完在插件页把 `dsh-feishu-relay` 关再开；网页端两项（`webPollMs` / `webToastMs`）改完刷新页面即可。

## 插件页即时设置

以下 16 项在 schema 中声明为 volatile，可在插件页的 `dsh-feishu-relay` 行配置页编辑；保存会写入 profile patch，并直接更新运行中的值：

- 值守与通知：`bridgeUnwatched`、`notifyOnTurnEnd`、`notifyOnError`
- 审批与超时：`approvalTimeoutMs`、`approvalTimeoutAction`、`questionTimeoutMs`、`fallbackDelayMs`、`nativeTimeoutMs`
- 消息与摘要：`backgroundChars`、`approvalArgsChars`、`summaryMode`、`summaryMaxPoints`、`summaryPointChars`
- 飞书文档：`docMode`、`questionDoc`、`docSectionChars`

其余项（如 `larkCli`、`cwd`、`stateDir`、`watchedSessions`、`safeCommands`、`interactiveCards`、`attachFiles`、`webPollMs`、`webToastMs`、`notifyDedupeMs`、`requestRetentionMs` 等）仍通过配置文件修改；`interactiveCards` 会影响启动时的事件消费者，改完需要把插件关再开。

---

## 一、账号与 `lark-cli`

### 账号

插件没有账号配置项。授权者取自 `@deepseek-ai/dsh-feishu` 的登录态：启动时读 `lark-cli auth status --json`，取当前登录用户作为被授权的人，消息按该用户的 open id 投递。要换授权者就在插件页换登录账号。

插件运行期间每 `identityCheckMs`（默认 60 秒）复查一次登录态，并按结果自动跟进：

| 复查结果 | 插件动作 |
|---|---|
| 身份没变 | 不动作，事件通道照常运行 |
| 换了登录用户 | 更新授权者、重启事件通道、清空已记录的会话 id（下次发送重新记录） |
| 换了关联应用 | 同上；重启让事件通道改用新应用的凭据 |
| 登出或读到失败 | 停止事件通道并进入待命，日志写明原因 |
| 重新登录 | 恢复为新的授权者并重启事件通道 |

### `larkCli`

`lark-cli` 可执行文件的绝对路径。**留空时自动探测**，一般保持留空。

探测顺序：

1. `larkCli` 显式填写 → 直接使用；不可执行时打 warn 并保持 idle，让配置错误在日志里暴露
2. 从当前 profile 的安装锚点解析 `@deepseek-ai/dsh-feishu` 包，再从它解析 `@larksuite/cli` 包，取包内 `bin/lark-cli[.exe]`（与官方飞书插件用的是同一个文件）
3. 上面解析不到时，直接解析 `@larksuite/cli` 包（某些安装布局下它被提升到 profile 顶层）

探测失败时插件打一条 warn 并保持 idle，按下表处理：

| 原因 | 含义 | 要做的动作 |
|---|---|---|
| `no-profile` | 没有 `profileContext`（headless / SDK 启动，非 `dsh` 启动的 profile） | 显式配置 `larkCli` |
| `no-package` | profile 里没有 `@larksuite/cli` | 安装 `@deepseek-ai/dsh-feishu`，或用 `larkCli` 指定 |
| `not-executable` | 包在，但 `bin` 里没有可执行文件 | 常见于 `pnpm-workspace.yaml` 的 `allowBuilds` 未批准该 CLI 版本：批准构建后重装，或打开飞书插件页触发它下载，或直接配 `larkCli` |

> 给 `@deepseek-ai/dsh-feishu` 配了 `binDir` 时，可执行文件在 `binDir` 指定处。此时把本插件的 `larkCli` 指到同一个目录。

## 二、值守与接管

| 配置 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `watchedSessions` | string[] | `[]` | 预置值守会话 ID。等价于对这些会话执行过 `/relay on`，用于开机即生效 |
| `bridgeUnwatched` | boolean | `true` | **未值守会话**在"没有网页客户端"时是否也接管。`true`：浏览器关了就把这类会话也推到飞书（人离开电脑也能接）；`false`：只有 `/relay on` 的会话走飞书，其余永远用 DSH 原生卡片 |

> 判定顺序：值守会话 → 一律接管；`subagent` 会话 → 一律不接管（父会话会统一汇报）；其余会话看 `bridgeUnwatched` 与"是否有网页客户端"。

## 三、超时、等待与审批判定

| 配置 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `approvalTimeoutMs` | number | `600000`（10 分钟） | 审批多久无人处理就按**拒绝**。仅在**没有网页客户端在线**时计时；网页在线时卡片仍可点，所以不计时 |
| `approvalTimeoutAction` | string | `reject` | 超时到了怎么处理：`reject` 按拒绝结算；`wait` 不结算、请求保持可答（由 `nativeTimeoutMs` 兜底），适合"人一会儿会回来"的场景 |
| `nativeTimeoutMs` | number | `1800000`（30 分钟） | 审批等待的**硬上限**，防止"网页显示在线但人不在"导致任务永久挂起。到达即按拒绝 |
| `questionTimeoutMs` | number | `0` | 提问等待上限。`0` = 一直等；设正数则超时后按**失败**返回，由工具报错告知 |
| `fallbackDelayMs` | number | `0` | 网页原生卡片弹出后多久**再推飞书**，给网页一个先答的机会。实测提问在网页从未胜出（0/12），所以默认 `0`（立即双推）；但**审批**在人盯着电脑时几秒内就会被网页答掉，`0` 会让每单都双推并多出一条「已在网页处理」。人在电脑前建议设 `15000`，纯远程用保持 `0`。网页不在线时该项被忽略，立即推飞书 |
| `maxPendingAgeMs` | number | `900000`（15 分钟） | 网页状态条与台账里"多久没处理就算过期"的门槛。实际扫掠阈值取 `max(本项, approvalTimeoutMs + 60s)` |
| `answerRetryCount` | number | `3` | 飞书回复解析不出选项时重问几次；用尽后整个提问按失败处理 |
| `interactiveCards` | boolean | `true` | 审批与 1–6 个选项的提问改发飞书交互卡片：审批/单选题点按钮，多选题勾选后点「提交选择」。需要飞书开发者后台「事件与回调 → 回调配置」启用并订阅 `card.action.trigger`（`im:message:readonly` 权限）。未订阅该回调时卡片回调消费者不可用，插件自动回退纯文本卡并在日志写明原因；状态条只按文本事件通道判断是否断开。关闭后回退纯文本卡与引用回复；按钮无响应时引用回复 `1`/`2` 或选项序号始终可用 |
| `unknownArgsPolicy` | string | `reject` | 审批参数读不到、且模型给的原因又短于 16 字时：`reject` 直接自动拒绝（不做盲批）；`ask` 仍然把卡片推给你，由你判断 |
| `safeCommands` | string[] | `[]` | **只读命令白名单**：正则字符串数组，匹配 `工具名 + 参数` 即直接放行，不推飞书。默认空表；单条模式超过 200 字符或正则非法会被忽略。命中会写日志 `approval auto-allowed by safeCommands` |
| `backgroundChars` | number | `200` | 提问卡附带的「背景」字数。`0` 关闭背景；超长时按句子边界保留结尾一段。**来源按优先级回落**：本轮助手回复 → 本轮工具结果（skill 脚本输出）→ 你上一条消息 |

## 四、通知

| 配置 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `notifyOnTurnEnd` | boolean | `true` | 轮次结束时是否推送摘要。`false` 则不推任何轮次通知（仍推提问与审批） |
| `notifyOnError` | boolean | `true` | 是否把报错并入轮次通知一起推。`false` 则报错信息完全丢弃 |
| `summaryMode` | string | `auto` | `digest` 只用规则摘要；`auto` 优先用宿主 LLM（失败/超时回退规则）；`off` 只报状态行 |
| `summaryMaxPoints` | number | `3` | 结束通知与日文档最多几条要点 |
| `summaryPointChars` | number | `60` | 每条要点的最大字符数 |
| `summaryMinCharsForLlm` | number | `0` | 正文超过多少字符才尝试 LLM 摘要；默认 `0` = 每轮都先试 LLM，失败/超时回退规则摘要 |
| `summaryLlmTimeoutMs` | number | `8000` | LLM 摘要超时；超时立即回退规则摘要，绝不阻塞轮次结束 |
| `docMode` | string | `session` | 完整正文落在飞书文档：`session` 每个会话一份、超过 `docRollAfterSections` 条后新开下一份（标题是 `## YYYY-MM-DD HH:MM:SS`）；`daily` 每个会话每天一份；`off` 关闭 |
| `docRollAfterSections` | number | `200` | `session` 模式下，一份文档写满多少条后新开下一份；`0` 表示一直追加 |
| `questionDoc` | boolean | `true` | 提问也写进在线文档（一节 `## <日期时间> 提问`，含完整背景与全部选项），卡片只留 1～2 句并给直达链接。设为 `false` 时背景只写在卡片里（上限 200 字） |
| `docFolderToken` | string | 空 | 日文档的父文件夹 token；留空放「我的空间」 |
| `docSectionChars` | number | `8000` | 写入文档的正文最大字符数 |
| `notifyDedupeMs` | number | `10000` | 同一会话两次结束通知的最小间隔，防转录抖动导致连推 |

> 通知只发给**值守会话**。未值守会话即使触发轮次结束也不推（除非它因 `bridgeUnwatched` 被接管，此时仍按值守语义处理）。
>
> 旧配置里的 `summaryChars`、`newSessionPreset`、`attachExcerptChars` 已移除：配置校验会保留这些未知字段但不生效。

## 五、附件与外发内容

| 配置 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `attachFiles` | boolean | `true` | **总开关**。卡片里引用的工作区文件是否作为附件补发。设 `false` 则完全不外发文件 |
| `attachMaxFiles` | number | `3` | 单条卡片最多附带几个文件。`0` 等于关闭（只发文字） |
| `attachMaxFileBytes` | number | `2097152`（2MB） | 超过该大小的文件不附件（不做内联摘录）。`0` 表示永不附件 |
| `approvalArgsChars` | number | `800` | 审批卡上显示多少字符的命令参数；下限 80。**超出部分在网页会话里看完整参数** |

> 安全边界：外发文件限于 `cwd` 之内（符号链接按 realpath 校验，指向工作区外的不发送），用相对路径引用。附件随提问、审批消息以及轮次结束通知补发，均受 `attachFiles` / `attachMaxFiles` / `attachMaxFileBytes` 控制。

## 六、网页端状态条与浮层

| 配置 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `webNoticeLimit` | number | `200` | 网页端**每个会话**保留的通知条数（状态条与「最近飞书往来」面板的数据源）。容量按会话独立计算：两个会话同时值守时互不挤占；总量另受 `4 ×` 该值 的全局上限约束。非法值会在配置校验时报错 |
| `webPollMs` | number | `2000` | 网页轮询 `/dsh-feishu-relay/notices` 的间隔。页面隐藏时暂停，恢复时立即补拉 |
| `webToastMs` | number | `10000` | 提问/审批浮层停留时长；鼠标悬停或键盘聚焦时暂停 |
| `identityCheckMs` | number | `60000` | 复查飞书登录态（登录用户与应用）的间隔。取值 10000–3600000；复查到变化就按上一节的表跟进 |

`webPollMs` 与 `webToastMs` 由后台随快照一起下发，改配置后**刷新页面**即可生效。

## 七、存储与日志

| 配置 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `stateDir` | string | `$DSH_HOME/dsh-feishu-relay` | 状态目录，存放 `state.json`、`relay.lock`、`relay.log` |
| `requestRetentionMs` | number | `604800000`（7 天） | 台账请求保留时长，过期自动清理 |
| `cwd` | string | `process.cwd()` | `lark-cli` 的工作目录，也是附件路径的解析基准。**必须包含你要外发的工作区文件** |

日志按 1MB 轮转（`relay.log` → `relay.log.1`）。

---

## 八、常用配方

### 1. 保守模式：只有值守会话走飞书，绝不外发文件

```yaml
bridgeUnwatched: false
attachFiles: false
notifyOnTurnEnd: false
questionTimeoutMs: 600000
```

适用：只在明确要求的会话里用手机接，其余全在电脑处理，且不希望任何文件出网。

### 2. 手机优先：网页不在就立刻推，且允许较大附件

```yaml
fallbackDelayMs: 0
attachMaxFileBytes: 10485760   # 10MB
approvalTimeoutMs: 1800000     # 30 分钟
```

适用：经常离开电脑，希望飞书先响。

### 3. 省流量：少轮询、短摘要、不摘录

```yaml
webPollMs: 5000
summaryMaxPoints: 1
summaryPointChars: 30
attachMaxFiles: 1
```

### 4. 排查期：保留更久、日志更详细

```yaml
requestRetentionMs: 2592000000   # 30 天
webPollMs: 1000
```

---

## 九、取值约定

- **布尔**：只认 `true` / `false`，其他值按默认处理。
- **0 的含义**：`questionTimeoutMs` / `fallbackDelayMs` / `attachMaxFiles` / `attachMaxFileBytes` / `backgroundChars` / `docRollAfterSections` / `notifyDedupeMs` 设 `0` 都是"关闭该行为"（`notifyDedupeMs=0` 表示不抑制重复通知），不是"立刻失败"。
- **非法值**：类型错误、越界或非法枚举会在配置校验时报错拒绝；旧配置里已移除的未知字段会保留但不生效。`bridgeUnwatched` / `attachFiles` / `interactiveCards` / `notifyOnTurnEnd` / `notifyOnError` 只有显式 `false` 才关闭。
- **`unknownArgsPolicy`** 只接受 `reject`（自动拒绝，默认）或 `ask`（仍然推送，由你人工判断）。

## 十、排错对照

| 现象 | 先查 |
|---|---|
| 插件完全不工作 | `relay.log` 写的原因：`还没有登录飞书…` / `还没有关联飞书应用…` / `机器人身份不可用…`（去插件页用 `@deepseek-ai/dsh-feishu` 关联应用并登录）；或 `lark-cli not found (<原因>)` |
| 收不到任何消息 | `/relay status` 看通道是否 ready；`lark-cli event status --json` 看 `active_consumers` 是否为 1 |
| 网页没卡片也没飞书消息 | 该会话是否值守、`bridgeUnwatched` 是否被设成 `false`、网页是否在线 |
| 手机点开附件打不开 | 文件是否在 `cwd` 内；`attachFiles` 是否被关；文件是否超过 `attachMaxFileBytes` |
| 交互卡片按钮点击无反应 | 飞书开发者后台是否启用「事件与回调 → 回调配置」并订阅 `card.action.trigger`；应用是否有 `im:message:readonly` 权限；`interactiveCards` 是否为 `false` |
| 审批总是自动拒绝 | 参数读不到且原因 < 16 字（`unknownArgsPolicy=reject`）；改成 `ask` 可避免 |
| 网页状态条一直"待回复" | 台账是否有活跃 waiter；`maxPendingAgeMs` 是否过大 |
