# dsh-feishu-relay 安装与前置条件

把飞书私聊接到 DSH：任务提问、权限审批、轮次结束与报错推送到飞书，可在手机上回答、审批、下发指令。

---

## 一、前置条件

按顺序准备好这五项。

### 1. DSH 本体

- 已安装并能正常启动 DSH（Web 或桌面端均可）。
- 本插件是 **Host-only bundle**：无独立进程，随 DSH 启动。

### 2. `@deepseek-ai/dsh-feishu`（提供 `lark-cli`）

- 这是官方飞书插件，负责安装并下载 `lark-cli` 可执行文件。
- **安装**：插件页 → 市场/本地 → 安装 `@deepseek-ai/dsh-feishu`。
- **连接账号**：插件页里该插件有账号区块，完成「配置应用」+「登录」两步，状态显示已连接。
- 本插件按约定路径使用它安装的 `lark-cli` 文件。

> 验证：`~/.dsh/profiles/<你的 profile>/node_modules/@larksuite/cli/bin/lark-cli.exe`（Windows）存在。

### 3. 飞书自建应用（机器人）

在 [飞书开放平台](https://open.feishu.cn/) 创建**企业自建应用**：

| 项 | 要求 |
|---|---|
| 应用能力 | 开启「机器人」 |
| 权限 | 接收消息、以机器人身份发消息（`im:message`、`im:message:send_as_bot`、`im:message:readonly` 等） |
| 事件订阅 | 订阅 `im.message.receive_v1`（接收消息），**订阅方式选「长连接」** |
| 回调配置 | 「事件与回调 → 回调配置」启用并订阅 `card.action.trigger`（交互卡片按钮需要；复用长连接，无需公网地址；未订阅时插件自动回退纯文本卡片、日志写明原因，通道状态仍正常；设 `interactiveCards: false` 可完全关闭交互卡片） |
| 发布 | 创建版本并发布，管理员审核通过 |
| 可用范围 | 至少包含你自己 |

> 长连接是本插件的核心：它用 `lark-cli event consume` 常驻接收事件，本机即可完成，无公网地址或内网穿透。

### 4. 关联应用并登录（用官方飞书插件完成）

在插件页用 `@deepseek-ai/dsh-feishu` 依次做两件事：

1. **关联应用** —— 用上面创建的企业自建应用完成「配置应用」；
2. **登录** —— 用你自己的飞书账号扫码/授权。

本插件启动时直接读 `lark-cli auth status --json` 得到「当前登录用户」，它就是被授权的人；消息按这个人的 open id 投递。

> 插件接受这个人在**你与机器人的私聊**里发的消息。授权者取自这一步的登录：换人登录就换授权者，登出即失效。

运行期间插件每 60 秒复查一次登录态（`identityCheckMs`）。换登录账号、换关联应用都会自动跟上：更新授权者、重启事件通道、清空旧的会话记录；登出则停止通道进入待命，重新登录后继续。

### 5. 工作目录

- `cwd` 决定两件事：附件路径的解析基准、`lark-cli` 的工作目录。
- **建议留空**，此时使用 DSH 进程的当前目录（通常就是你的工作区）。
- 要发工作区文件到飞书时，把文件放在这个目录内（相对路径）。

---

## 二、安装步骤

### 1. 添加插件并安装

左侧栏 **插件（Plugins）** → **添加插件（Add plugin）** → 在包名栏输入：

```
github:peregrin-cairn/dsh-feishu-relay
```

→ **安装**。包名栏接受包名、Git 地址、tarball 与本地绝对路径，"添加插件"右侧箭头里还有「安装第三方插件」等入口，效果相同。

安装结果里的 `application` 就是权威答复：`applied` 表示插件已在运行的 profile 里挂载完成，Host 那一半（事件通道、发消息、`/relay on`）立即工作。只有环境没有 HMR 时它才是 `restart-required`，那时按提示重启一次 DSH。

装完**刷新网页**：圆环与状态条属于 Client 那一半，网页在加载时建立模块表，刷新后才会出现。

装上新版本后要让新代码跑起来，要按改动类型区分：

| 改的东西 | 怎么生效 |
|---|---|
| 配置字段（`cordis.patch.yml` 里那一行） | **关再开**插件行即可，配置会重新读取 |
| 代码（`src/*.js`、`client.js`） | **重启 DSH 进程**。DSH 按路径缓存模块，插件重挂拿到的仍是内存里的旧模块，磁盘上的新文件要等进程重启才执行 |

代码升级后，`relay.log` 里重新出现 `lark-cli resolved` 与 `event channel ready` **只能说明插件重挂了**。判据要用新版本独有的行为：比如 0.1.6 起提问卡的选项行会被截到 40 字，看到截断就说明新代码在跑。

### 2. 加上插件索引（要用一键升级时）

`github:…` 这种分支 spec 装的副本，升级要卸载重装。想让插件页出现 **Update** 按钮，改成从索引安装：DSH 只对「索引里列出了更高版本、且副本钉在某个 commit」的插件提供 Update。

在插件页加上这个索引：

```
https://raw.githubusercontent.com/peregrin-cairn/dsh-feishu-relay/main/index.json
```

装过「自定义插件索引」bundle 时，插件页会多出 **发现（Discover）** 标签页，在那里添加并安装；也可以直接写进 profile 的 `cordis.patch.yml`（已有 `indexes` 就在末尾追加）：

```yaml
- id: plugin-market
  config:
    indexes:
      - https://raw.githubusercontent.com/peregrin-cairn/dsh-feishu-relay/main/index.json
```

从索引安装的副本形如：

```
git+https://github.com/peregrin-cairn/dsh-feishu-relay.git#<40 位 commit>
```

**只有这种钉 commit 的副本才会出现 Update 按钮。**

四种装法的对照：

| 方式 | 在添加插件里输入 | 升级 |
|---|---|---|
| 分支直装（最省事） | `github:peregrin-cairn/dsh-feishu-relay` | 卸载后重装 |
| 索引安装（可 Update） | 先在索引/发现页找到「飞书值守」 | 插件页出现 **Update** |
| 钉 commit 手装 | `github:peregrin-cairn/dsh-feishu-relay#<40 位 commit>` | 有索引时可 Update |
| 本地目录 | 选择该目录 | 链接，改完重载即生效 |
| agent 代装 | `plugin_manager` 的 `install_bundle` | 同上 |

### 3. 升级

装了索引 + 钉 commit 之后，新版本发布时插件页会直接出现 **Update**（发现页该插件卡片也有）。点它走「卸载旧版 → 装新版」，失败会自动装回旧版。

实现上，升级依赖三件事同时成立：

1. 当前副本由钉 commit 的 Git spec 安装（`plugin-manager` 记为 `update: 'git'`）；
2. 索引里列出了更高的 `version`，且 `source.commit` 指向同一个仓库；
3. 索引里的 `engines.dsh` 接受你正在跑的 DSH 版本。

发版流程是：改 `package.json` 的版本号 → 提交并推 main → 打 `v*` tag 并推 tag，仓库的 `release` 工作流会把索引指向该 tag 并写回 `index.json`。

完整步骤、失败排查与已知延迟见 [`releasing.md`](releasing.md)。

### 4. 配置

账号部分由第 4 步的登录提供。需要时在插件行表单里改这几项：

| 想做的事 | 填什么 |
|---|---|
| 换一个 `lark-cli` | `larkCli` = 绝对路径 |
| 让附件按别处解析 | `cwd` = 工作目录 |
| 人在电脑前、只想远程兜底 | `fallbackDelayMs` = `15000` |

其余 30 多个字段都带默认值与类型校验——填错会在插件页被拦下并指出字段名（例如 `approvalTimeoutMs must be between 1000 and 86400000`）。

也可以手写。插件包自带的 `cordis.patch.yml` **只是模板**；要覆盖就在**自己 profile** 的 patch 层写：

文件：`<DSH_HOME>/profiles/<profile>/cordis.patch.yml`（Windows 一般是 `C:\Users\<你>\.dsh\profiles\web\cordis.patch.yml`）

```yaml
- id: dsh-feishu-relay
  config:
    fallbackDelayMs: 15000
```

> 覆盖项的 `config` 会**整体替换**模板里的 `config`。写了覆盖后，把要用的字段在这一份里写全；其余字段取插件内默认值。

### 5. 让它生效

改过配置就 **设置 → 插件 → `dsh-feishu-relay` 关再开**，这一行的配置会被重新读取。改的是网页端两项（`webPollMs` / `webToastMs`）时刷新页面即可。

### 6. 打开值守

在需要远程盯着的会话里发：

```
/relay on
```

---

## 三、验证清单

按顺序逐项确认，每步通过后再看下一步。

| 步骤 | 怎么查 | 期望 |
|---|---|---|
| 1. 插件已加载 | 插件页该行为启用 | 状态为启用 |
| 2. CLI 已定位 | `~/.dsh/dsh-feishu-relay/relay.log` 搜 `lark-cli resolved` | `lark-cli resolved (anchor:…) -> …\bin\lark-cli.exe` |
| 3. 事件通道就绪 | 同上搜 `event channel ready` | 出现该行 |
| 4. 消费者就绪 | `lark-cli event status --json` | `interactiveCards` 默认开启且已订阅回调时 `active_consumers: 2`（文本 + 卡片回调）；关闭或未订阅回调时正常为 `1` |
| 5. 能发出消息 | 在会话里发 `/relay test` | 飞书收到一条测试消息 |
| 6. 能收到回复 | 引用测试消息回一句话 | 会话收到该指令（回执「已投递」） |
| 7. 开关值守有回执 | 发 `/relay on`，再发 `/relay off` | 飞书各收到一条「【值守】… 已开启 / 已关闭」；同一状态重复发命令只回网页提示 |
| 8. 提问能接管 | 让任务提一个问题 | 飞书收到「【DSH 提问】」，引用回复序号后任务继续 |
| 9. 交互卡片 | 触发一个审批、单选题或多选题 | 审批/单选点击按钮，多选勾选后点「提交选择」；任务继续且卡片变为结果卡。无响应时检查回调配置，引用回复仍可兜底 |

---

## 四、常见问题

### 插件待命时，日志里写明下一步

`~/.dsh/dsh-feishu-relay/relay.log` 里的一条日志对应一个动作：

| 日志 | 要做的动作 |
|---|---|
| `还没有登录飞书（…）` | 插件页用 `@deepseek-ai/dsh-feishu` 登录 |
| `还没有关联飞书应用` | 插件页用 `@deepseek-ai/dsh-feishu` 关联应用 |
| `机器人身份不可用（…）` | 重新登录；仍失败就检查应用的机器人能力与权限 |
| `读取飞书登录状态失败：…` | 先让 `lark-cli` 可执行，再重启插件 |
| `no-profile` | 把 `larkCli` 配成绝对路径 |
| `no-package` | 安装并连好 `@deepseek-ai/dsh-feishu`，或用 `larkCli` 指定 |
| `not-executable` | 见下一条 `allowBuilds` |
| `explicit-invalid` | 检查 `larkCli` 路径；插件按配置值使用它 |

### `allowBuilds` 拦住了新版本的 CLI

如果 `pnpm-workspace.yaml` 里 `allowBuilds` 是按版本列举的（例如只有 `"@larksuite/cli@1.0.97": true`），`dsh-feishu` 升级带出新版本时其安装脚本会被跳过，`bin` 里就没有可执行文件。

处理：批准该版本构建（`pnpm approve-builds` 或更新 `allowBuilds`）后重装，或打开飞书插件页触发安装，或把 `larkCli` 指到一份可用的 `lark-cli`。

### 给 `dsh-feishu` 配了 `binDir`

此时文件在 `binDir` 指定处。请把本插件的 `larkCli` 指到**同一个目录**。

### 手机能收到，但回消息没反应

- 确认是**引用**对应消息回复（审批/提问靠引用定位是哪一单）。
- 如果点的是卡片按钮：确认飞书开发者后台已启用「回调配置」并订阅 `card.action.trigger`、应用具备 `im:message:readonly` 权限；暂时可用引用回复 `1`/`2` 或序号兜底。
- 确认发消息的账号就是 `@deepseek-ai/dsh-feishu` 当前登录的用户。
- 确认在**你与机器人的私聊**里发。

### 多个 profile

**选一个 profile 启用本插件。** 两个 profile 同时启用时，每个各起一个事件消费者，同一条消息被处理两次；默认 `stateDir` 在 `$DSH_HOME` 下跨 profile 共享，会互相覆盖 `state.json`。

### 隐私

- 推送内容会留在飞书服务器与锁屏通知里（会话标题、输出摘要、审批的命令原文）。
- `attachFiles: true` 会把卡片里引用的**工作区文件**作为附件发到飞书。敏感环境设 `attachFiles: false`。
- 暂停推送用 `/relay off`，停用插件也行。

### lark-cli 版本

当前验证过的版本是 `lark-cli 1.0.97`。插件依赖它的 `event consume` 输出格式、`im +messages-*` 命令形状与 `--idempotency-key` 行为；升级大版本后出现异常时，先把 CLI 版本固定回 1.0.97。

---

## 五、卸载

1. **设置 → 插件 → `dsh-feishu-relay`** 关闭并移除（或 `plugin_manager` 的 `remove_bundle`）。
2. 可选清理状态目录：删除 `~/.dsh/dsh-feishu-relay/`（其中 `state.json` 保存值守列表、`relay.log` 是日志）。
3. 要移除飞书能力时，同时停用 `@deepseek-ai/dsh-feishu`；`lark-cli` 的凭据在 `~/.lark-cli/`。
