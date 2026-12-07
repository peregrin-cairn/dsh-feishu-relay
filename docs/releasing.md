# 发版流程

一次发版把同一个版本送到两条安装渠道，各自由一个工作流完成：

| 渠道 | 装法 | 更新来自 | 工作流 |
|---|---|---|---|
| Git | `github:peregrin-cairn/dsh-feishu-relay#<commit>` | 插件索引 | `.github/workflows/release.yml` |
| npm | `dsh-feishu-relay@<版本>` | npm registry | `.github/workflows/publish.yml` |

DSH 只为这两种来源提供 Update：Git 副本读插件索引，registry 副本直接读 registry（`plugin-manager/README.md:58`）。索引是插件市场索引格式 1 的一份声明，**钉住一个 40 位 commit**；某个版本的提交在打 tag 之前并不存在，所以索引由工作流在推 `v*` tag 时重写并提交回 `main`。

## 发一个版本的完整步骤

```powershell
cd <仓库目录>

# 1. 改版本号：package.json → "version": "0.1.0"

# 2. 提交代码（版本号改动包含在这一步里）
git add -A
git commit -m "feat: ..."

# 3. 先推 main
git push origin main

# 4. 打 tag 并推 tag —— 工作流从这里接手
git tag -a v0.1.0 -m "dsh-feishu-relay 0.1.0"
git push origin v0.1.0
```

推 tag 后，工作流依次做五件事：

1. `make-index.mjs --commit <tag 提交> --version <tag 版本>` 写索引；
2. 跑全量测试（`node --test test/*.test.js`）；
3. 把 `index.json` 提交回 `main`，提交者为 `github-actions[bot]`；
4. 回读 git 确认 `main` 指向的提交真的列出了这个版本与该提交，否则判红；
5. 轮询线上索引，报告 CDN 何时可读（缓存未过只告警）。

同一个 tag 还会触发 `publish.yml`：核对 tag 名与 `package.json` 版本一致 → 跑全量测试 → `npm publish` → 回读 registry 确认该版本可查。没有配置 `NPM_TOKEN` 时这一步是 **skip**（只留一条 notice），Git 渠道照常发布。

## 配置 npm 发布

1. 在 GitHub 仓库的 Settings → Secrets and variables → Actions 里加 `NPM_TOKEN`，值取 npm 的 **Automation** token（Account → Access Tokens）。
2. 之后每次推 `v*` tag，`publish.yml` 自动发布；版本号已存在时 npm 会拒绝，所以每个版本必须递增。

手工发布（不经工作流）：

```powershell
npm login
npm publish --access public
```

发布前可以本地核对会打进包里的文件：

```powershell
npm pack --dry-run
```

`files` 里列出的内容才会进包；`cordis.patch.yml`、`client.js`、`icon.svg`、`locale/*.json`、`src/` 都要列进去，`test/publish.test.js` 会核对这一点。

## 每一步的作用

| 要求 | 原因 |
|---|---|
| 版本号与代码在同一个提交里，tag 打在那个提交上 | 工作流钉的是 `github.sha`，装下来的是该提交的 `package.json`；版本号还没提交就打 tag，装到的就是旧版本号 |
| 先推 main，再推 tag | tag 要落在已经存在于远端的提交上，工作流从 `main` 取代码才能看到这次改动 |
| 生成器核对钉住提交的清单 | `make-index.mjs` 读 `git show <commit>:package.json`，版本或 `engines.dsh` 对不上就拒绝写入，把问题挡在工作流第一步 |
| tag 名与清单版本一致 | 索引工作流用 `${TAG#v}` 当版本号；发布工作流按它核对，不一致直接失败 |
| `private` 保持为 `false` | 它决定 `npm publish` 能否进行；Git 安装不看这个字段 |

## 手工补发一次索引

工作流未命中或需要修正时（例如 tag 已推但没触发），在本地补：

```powershell
$tag = 'v0.1.0'
$sha = git rev-list -n 1 $tag
node scripts/make-index.mjs --commit $sha --version ($tag -replace '^v', '') --write
git add index.json
git commit -m "chore: publish $tag to the plugin index"
git push origin main
```

生成器会核对 `$sha` 里的 `package.json`；版本对不上时先确认 tag 是否打在了包含版本号的提交上。

## 验证发版结果

```powershell
node --test test/*.test.js                  # 含「索引最新版本 = 清单版本」与工作流完整性断言
node -e "const i=require('./index.json');console.log(i.plugins[0].versions[0])"

# 核对钉住的那个提交自己声明的版本：
$pin = node -p "require('./index.json').plugins[0].versions[0].source.commit"
git show "${pin}:package.json"
```

## 已知延迟

`raw.githubusercontent.com` 带 `cache-control: max-age=300`，新版本发布后**约 5 分钟**才能在 DSH 里看到 Update。工作流里的回读断言会重试 40 次（每次 10 秒）；手工核对时等这段缓存过去再刷新插件页。

## 失败怎么定位

工作流的步骤名就是判据：

| 失败的步骤 | 对应的动作 |
|---|---|
| Point the index at this tag | 生成器拒绝了：tag 打在了版本号还没更新的提交上。把版本号提交后重新打 tag |
| Verify the release before publishing it | 测试失败，最常见的原因是清单版本与 tag 名不一致 |
| Commit the index | `index.json` 没有变化（该版本已经发布过），或推送被分支保护拒绝 |
| Confirm main carries this release | 索引已提交但 `main` 指向的不是这次提交，通常是并发推送；重跑工作流 |
| Report how soon the index becomes readable | 只告警不失败：索引已发布，CDN 仍在缓存旧文件 |

> 一条踩过的坑：`scripts/*.mjs` 里判断「是否被直接执行」必须用 `pathToFileURL(process.argv[1])`。手工拼 `file:///` 在 Windows 上恰好正确，在 Linux 上会得到 `file:////home/...`，脚本于是**静默什么都不做却返回 0**，发布看起来成功、索引其实没变。

## 发版时遵守的三条

- 让工作流写 `index.json`：它按版本去重覆盖，手工编辑的值会在下一次发布时被冲掉。
- 每个版本用一个新的 tag：改版本号就递增 tag（`v0.1.0` → `v0.1.1`）。
- 保持 `.github/workflows/release.yml` 存在：`test/workflow.test.js` 会核对它的触发器、钉提交方式与测试步骤。
