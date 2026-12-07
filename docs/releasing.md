# 发版流程

DSH 的「一键升级」依赖仓库根的 `index.json`：它是插件市场索引格式 1 的一份声明，**钉住一个 40 位 commit**。索引由发版时手工生成并提交，`scripts/make-index.mjs` 负责写文件。

## 发一个版本的完整步骤

```powershell
cd <仓库目录>

# 1. 改版本号：package.json → "version": "0.1.0"，tag 名与它保持一致

# 2. 提交代码改动
git add -A
git commit -m "feat: ..."

# 3. 把索引指向这次提交（本地测试里「最新索引版本 = 清单版本」靠它成立）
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
| 改完 `package.json` 就重新生成索引 | 测试断言「索引里最新的版本 = 清单里的版本」，两者必须同一次提交里对齐 |
| 索引里的 `commit` 指向真实提交 | DSH 按这个 40 位 commit 去拉代码，写错就装到别的版本或直接失败 |
| 先推 main，再推 tag | tag 要落在已经存在于远端的提交上，工作流与安装方才能解析 |
| tag 名与清单版本一致 | 版本号出现在三处：`package.json`、`index.json`、tag 名 |

## 验证发版结果

```powershell
node --test test/*.test.js                  # 含索引与清单版本一致性断言
node -e "const i=require('./index.json');console.log(i.plugins[0].versions[0])"
```

## 已知延迟

`raw.githubusercontent.com` 带 `cache-control: max-age=300`，新版本发布后**约 5 分钟**才能在 DSH 里看到 Update。手工核对时等缓存过去再刷新插件页。

## 失败怎么定位

| 现象 | 对应的动作 |
|---|---|
| `make-index.mjs` 报错 | 检查 tag 名是不是合法 SemVer、commit 是不是完整 40 位 |
| 测试里版本一致性失败 | `package.json` 与 `index.json` 的版本没对齐，重新生成索引 |
| DSH 里装到的还是旧版本 | 索引指向旧提交，或 CDN 缓存未过；先核对 `index.json` 再等缓存 |
| `git push` 被拒 | 先 `git pull --rebase`，把主线改动并进来再推 |

> 一条踩过的坑：`scripts/*.mjs` 里判断「是否被直接执行」必须用 `pathToFileURL(process.argv[1])`。手工拼 `file:///` 在 Windows 上恰好正确，在 Linux 上会得到 `file:////home/...`，脚本于是**静默什么都不做却返回 0**，发布看起来成功、索引其实没变。

## 发版时遵守的三条

- 用 `scripts/make-index.mjs` 写 `index.json`：它按版本去重、按语义化顺序排序，手工编辑容易漏字段。
- 每个版本用一个新的 tag：改版本号就递增 tag（`v0.1.0` → `v0.1.1`）。
- 保持 `private: true`：它作用于 npm 发布，Git 安装按仓库内容工作。
