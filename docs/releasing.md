# 发版流程

DSH 的「一键升级」依赖仓库根的 `index.json`：它是插件市场索引格式 1 的一份声明，**钉住一个 40 位 commit**。索引由发版时手工生成并提交，`scripts/make-index.mjs` 负责写文件。

## 发一个版本的完整步骤

```powershell
cd <仓库目录>

# 1. 改版本号：package.json → "version": "0.1.0"，tag 名与它保持一致

# 2. 先提交代码改动（版本号在这一步就进了提交）
git add -A
git commit -m "feat: ..."

# 3. 再把这个提交写进索引。生成器会读该提交里的 package.json 核对版本与 engines，
#    不一致就拒绝写入 —— 所以必须钉「已经含新版本号」的那个提交。
$sha = git rev-parse HEAD
node scripts/make-index.mjs --commit $sha --version 0.1.0 --write
git add index.json
git commit -m "chore: index 0.1.0"

# 4. 先推 main，再推 tag
git push origin main
git tag v0.1.0
git push origin v0.1.0
```

## 每一步的作用

| 要求 | 原因 |
|---|---|
| 版本号与代码在同一个提交里 | 索引钉的是提交，装下来的是那个提交的 `package.json`；版本号还没提交就生成索引，钉到的就是旧提交 |
| 生成器核对钉住提交的清单 | 它读 `git show <commit>:package.json`，版本或 `engines.dsh` 对不上就拒绝写入，把问题挡在推送之前 |
| 索引里的 `commit` 指向真实提交 | DSH 按这个 40 位 commit 去拉代码，写错就装到别的版本或直接失败 |
| 先推 main，再推 tag | tag 要落在已经存在于远端的提交上，工作流与安装方才能解析 |
| tag 名与清单版本一致 | 版本号出现在三处：`package.json`、`index.json`、tag 名 |

## 验证发版结果

```powershell
node --test test/*.test.js                  # 含索引与清单版本一致性断言
node -e "const i=require('./index.json');console.log(i.plugins[0].versions[0])"
# 核对钉住的那个提交自己声明的版本：
git show "$(node -p 'require(\"./index.json\").plugins[0].versions[0].source.commit'):package.json"
```

## 已知延迟

`raw.githubusercontent.com` 带 `cache-control: max-age=300`，新版本发布后**约 5 分钟**才能在 DSH 里看到 Update。手工核对时等缓存过去再刷新插件页。

## 失败怎么定位

| 现象 | 对应的动作 |
|---|---|
| `索引未写入：提交里的 version 是…` | 把版本号改动提交后，钉新的 HEAD 重新生成 |
| `索引未写入：该提交里的 package.json 读取失败…` | commit 写错或还没提交时出现；核对 `git rev-parse HEAD` |
| `make-index.mjs` 报错 | 检查 tag 名是不是合法 SemVer、commit 是不是完整 40 位 |
| 测试里版本一致性失败 | `package.json` 与 `index.json` 的版本没对齐，重新生成索引 |
| DSH 里装到的还是旧版本 | 索引指向旧提交，或 CDN 缓存未过；先核对 `index.json` 再等缓存 |
| `git push` 被拒 | 先 `git pull --rebase`，把主线改动并进来再推 |

> 一条踩过的坑：`scripts/*.mjs` 里判断「是否被直接执行」必须用 `pathToFileURL(process.argv[1])`。手工拼 `file:///` 在 Windows 上恰好正确，在 Linux 上会得到 `file:////home/...`，脚本于是**静默什么都不做却返回 0**，发布看起来成功、索引其实没变。

## 发版时遵守的三条

- 用 `scripts/make-index.mjs` 写 `index.json`：它按版本去重、按语义化顺序排序，手工编辑容易漏字段。
- 每个版本用一个新的 tag：改版本号就递增 tag（`v0.1.0` → `v0.1.1`）。
- 保持 `private: true`：它作用于 npm 发布，Git 安装按仓库内容工作。
