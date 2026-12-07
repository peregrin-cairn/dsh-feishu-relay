# 发版流程

DSH 的「一键升级」依赖仓库根的 `index.json`：它是插件市场索引格式 1 的一份声明，**钉住一个 40 位 commit**。某个版本的提交在打 tag 之前才产生，所以索引由 `.github/workflows/release.yml` 在每次推 `v*` tag 时重写并提交回 `main`。

## 发一个版本的完整步骤

```powershell
cd <仓库目录>

# 1. 改版本号（tag 名必须与它一致，工作流用 tag 名当版本号）
#    package.json → "version": "0.2.0"

# 2. 提交代码改动
git add -A
git commit -m "feat: ..."

# 3. 在本地把索引指向这个提交（保证本地跑测试时「最新索引版本 = 清单版本」成立）
$sha = git rev-parse HEAD
node scripts/make-index.mjs --commit $sha --version 0.2.0 --write
git add index.json
git commit -m "chore: index 0.2.0"

# 4. 先推 main，再推 tag
git push origin main
git tag v0.2.0
git push origin v0.2.0
```

推 tag 后，工作流依次做四件事：

1. `make-index.mjs` 把索引指向该 tag 的提交；
2. 跑全量测试（`node --test test/*.test.js`）；
3. 把 `index.json` 提交回 `main`，提交者为 `github-actions[bot]`；
4. **回读线上索引**，确认那份文件真的列出了这个版本与这个提交，否则判红。

## 每一步的作用

| 要求 | 原因 |
|---|---|
| 先推 main，再推 tag | 工作流从 `main` 取代码；顺序反过来它取到上一个版本，测试里「最新索引版本 = 清单版本」失败 |
| tag 名与 `package.json` 版本一致 | 工作流用 tag 名当版本号写进索引 |
| 本地先跑第 3 步 | 本地测试的同一断言需要索引已指向新版本 |

## 已知延迟

`raw.githubusercontent.com` 带 `cache-control: max-age=300`，新版本发布后**约 5 分钟**才能在 DSH 里看到 Update。工作流里的回读断言会重试 20 次（每次 6 秒）；手工核对时等这段缓存过去再刷。

## 失败怎么定位

工作流的步骤名就是判据：

| 失败的步骤 | 对应的动作 |
|---|---|
| Point the index at this tag | 生成器报错，通常是 tag 名不是合法 SemVer 或提交不是 40 位 |
| Verify the release before publishing it | 测试失败，最常见是版本号与 tag 不一致 |
| Commit the index | `index.json` 没有产生变化（说明生成器没真正执行），或推送被分支保护拒绝 |
| Confirm the published index lists this release | 索引已提交但线上读不到，通常是 CDN 延迟超过 2 分钟，或提交没推上去 |

> 一条踩过的坑：`scripts/*.mjs` 里判断「是否被直接执行」必须用 `pathToFileURL(process.argv[1])`。手工拼 `file:///` 在 Windows 上恰好正确，在 Linux 上会得到 `file:////home/...`，脚本于是**静默什么都不做却返回 0**，发布看起来成功、索引其实没变。

## 发版时遵守的三条

- 让 `index.json` 的 `version` 与 `commit` 由工作流写入：它按版本去重覆盖，手工改写的值会被下一次发布冲掉，且与 tag 脱节。
- 每个版本用一个新的 tag：GitHub 为一个 tag 只触发一次工作流，改版本号就递增 tag（`v0.2.0` → `v0.2.1`）。
- 保持 `private: true`：它作用于 npm 发布，Git 安装按仓库内容工作。
