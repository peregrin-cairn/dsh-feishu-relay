#!/usr/bin/env node
/**
 * Writes `index.json`, the plugin-market index that makes one-click upgrades work.
 *
 * DSH offers Update for a Git-installed copy only when a configured market index
 * lists a newer version that pins a commit of the same repository directory
 * (`plugin-market/README.md`, `plugin-manager/src/index.ts:189-208`). That means the
 * index must name an exact 40-hex commit, which cannot be hand-maintained across
 * releases: the commit of the release does not exist until it is tagged. This script
 * writes the entry for one release, and the release workflow runs it on every tag.
 *
 * Rules it must satisfy, read from the format's validator
 * (`plugin-market-index/src/index.ts`):
 * - `commit` is a lowercase 40-hex-digit SHA;
 * - the version's `url` is a canonical https URL naming at least two path segments;
 * - `publishTimestamp` is an integer number of Unix seconds;
 * - every `versions` array is non-empty and sorted by descending SemVer precedence;
 * - a localized text object must contain `en`.
 *
 * Usage:
 *   node scripts/make-index.mjs --commit <40-hex> [--version 1.2.3] [--timestamp <unix>] [--write]
 *   node scripts/make-index.mjs --check --commit <40-hex>
 *
 * `--check` exits 1 when the index does not already carry the package's version at
 * that commit, which is what a release job needs to know before publishing.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const REPOSITORY = 'https://github.com/peregrin-cairn/dsh-feishu-relay'
const ICON = 'https://raw.githubusercontent.com/peregrin-cairn/dsh-feishu-relay/main/icon.svg'
const AUTHOR = 'peregrin-cairn'

/**
 * Display copy for the index.
 *
 * Kept here rather than read from the manifest: `description` there is one
 * Chinese sentence, and the format requires an `en` member.
 */
const COPY = {
  title: { en: 'Feishu relay', zh: '飞书值守' },
  description: {
    en: 'Answer DSH questions and approvals from a Feishu chat, and send the next instruction from the phone.',
    zh: '把 DSH 的提问、审批、轮次结束与报错推到飞书，并可在手机上回答、审批或下发指令。',
  },
}

/** `1.2.3-alpha.1` → its parts; undefined when the text is not a SemVer version. */
export function parseSemver(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(text ?? ''))
  if (match === null) return undefined
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] }
}

/** SemVer precedence between two prerelease strings: absence ranks highest. */
function comparePrerelease(left, right) {
  if (left === undefined && right === undefined) return 0
  if (left === undefined) return 1
  if (right === undefined) return -1
  const a = left.split('.')
  const b = right.split('.')
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const one = a[index]
    const other = b[index]
    if (one === undefined) return -1
    if (other === undefined) return 1
    const oneNumeric = /^\d+$/.test(one)
    const otherNumeric = /^\d+$/.test(other)
    if (oneNumeric && otherNumeric) {
      const delta = Number(one) - Number(other)
      if (delta !== 0) return delta < 0 ? -1 : 1
      continue
    }
    // A numeric identifier always ranks below an alphanumeric one.
    if (oneNumeric !== otherNumeric) return oneNumeric ? -1 : 1
    if (one !== other) return one < other ? -1 : 1
  }
  return 0
}

/** SemVer precedence: negative when `left` sorts before `right`. */
export function compareSemver(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (a === undefined || b === undefined) throw new Error(`not a SemVer version: ${String(a === undefined ? left : right)}`)
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1
  }
  return comparePrerelease(a.pre, b.pre)
}

/**
 * The index's plugin record with one version added or replaced.
 *
 * Replacing by version keeps the script idempotent: re-running it for the same
 * release, as a retried workflow does, must not append a duplicate.
 */
export function upsertVersion(plugin, entry) {
  // The commit lives under `source`, as the format defines it.
  const commit = entry.source?.commit
  if (!/^[0-9a-f]{40}$/.test(String(commit))) throw new Error(`commit must be a lowercase 40-hex SHA: ${String(commit)}`)
  if (!Number.isInteger(entry.publishTimestamp) || entry.publishTimestamp < 0) {
    throw new Error(`publishTimestamp must be integer Unix seconds: ${String(entry.publishTimestamp)}`)
  }
  if (parseSemver(entry.version) === undefined) throw new Error(`not a SemVer version: ${String(entry.version)}`)
  const kept = plugin.versions.filter((version) => version.version !== entry.version)
  const versions = [...kept, entry].sort((left, right) => compareSemver(right.version, left.version))
  return { ...plugin, versions }
}

/** The plugin record for this repository, without versions. */
export function pluginRecord({ name }) {
  return {
    name,
    title: { ...COPY.title },
    description: { ...COPY.description },
    // The index is read over HTTP, but an absolute URL also survives a later switch
    // to a `git+https` source, which rejects a relative icon.
    icon: ICON,
    author: AUTHOR,
    homepage: REPOSITORY,
    repository: { url: REPOSITORY },
    metadata: {
      category: 'integration',
      keywords: ['dsh', 'dsh-plugin', 'feishu', 'lark', 'notifications', 'approvals'],
      labels: [],
      sortKeys: {},
    },
  }
}

/** A complete format-1 index around one plugin record. */
export function buildIndex({ plugin, title, description }) {
  return {
    format: 1,
    title,
    description,
    metadata: {
      categories: { integration: { title: { en: 'Integration', zh: '集成' } } },
      labels: {},
      sortKeys: {},
    },
    plugins: [plugin],
  }
}

/**
 * Whether the index already lists this version at this commit.
 *
 * @returns a sentence naming the mismatch, or undefined when it matches.
 */
export function indexMismatch(index, { name, version, commit }) {
  const plugin = index.plugins?.find((member) => member.name === name)
  if (plugin === undefined) return `index.json does not list ${name}`
  const entry = plugin.versions?.find((member) => member.version === version)
  if (entry === undefined) return `index.json does not list version ${version}`
  if (entry.source?.commit !== commit) return `version ${version} pins ${String(entry.source?.commit)}, not ${commit}`
  return undefined
}

/**
 * Reads `package.json` as it exists in one commit.
 *
 * The index installs a tree, not the working directory, so what matters is the
 * manifest inside the pinned commit. Reading it from git is the only way to know.
 *
 * @param commit - the 40-hex commit the index would pin.
 * @param cwd - the repository directory.
 * @returns the parsed manifest, or undefined when git cannot produce it.
 */
export function readManifestAtCommit(commit, { cwd } = {}) {
  const shown = spawnSync('git', ['show', `${commit}:package.json`], { cwd, encoding: 'utf8' })
  if (shown.status !== 0) return undefined
  try {
    return JSON.parse(shown.stdout)
  } catch {
    return undefined
  }
}

/**
 * Whether the commit an entry pins actually declares that version.
 *
 * Publishing an entry whose commit predates the version bump installs a tree that
 * announces a different version and a different DSH requirement, so DSH either
 * refuses it or installs something older than the release claims. The mistake is
 * invisible until after the push, which is why it is checked before writing.
 *
 * @returns a sentence naming the difference, or undefined when they agree.
 */
export function pinnedManifestMismatch({ version, engines, manifest }) {
  if (manifest === undefined) return '该提交里的 package.json 读取失败：确认 commit 存在且已提交'
  const problems = []
  if (manifest.version !== version) {
    problems.push(`提交里的 version 是 ${manifest.version}，索引要写的是 ${version}`)
  }
  const declared = manifest.engines?.dsh
  const wanted = engines?.dsh
  if (wanted !== undefined && declared !== wanted) {
    problems.push(`提交里的 engines.dsh 是 ${declared ?? '（缺失）'}，索引要写的是 ${wanted}`)
  }
  return problems.length === 0 ? undefined : problems.join('；')
}

function parseArgs(argv) {
  const options = { write: false, check: false, verify: true }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--write') options.write = true
    else if (arg === '--check') options.check = true
    else if (arg === '--no-verify') options.verify = false
    else if (arg === '--commit') options.commit = argv[++index]
    else if (arg === '--version') options.version = argv[++index]
    else if (arg === '--timestamp') options.timestamp = Number(argv[++index])
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log('node scripts/make-index.mjs --commit <40-hex> [--version X] [--timestamp N] [--write|--check]')
    return 0
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const indexPath = join(root, 'index.json')
  // The first release has no index yet; bootstrapping it is the same write.
  const current = existsSync(indexPath)
    ? JSON.parse(readFileSync(indexPath, 'utf8'))
    : buildIndex({
      plugin: { ...pluginRecord({ name: manifest.name }), versions: [] },
      title: { ...COPY.title },
      description: { ...COPY.description },
    })
  const version = options.version ?? manifest.version
  const commit = options.commit
  if (commit === undefined) {
    console.error('--commit is required: the index pins the commit it installs')
    return 2
  }

  if (options.check) {
    const mismatch = indexMismatch(current, { name: manifest.name, version, commit })
    if (mismatch === undefined) {
      console.log(`index.json 已列出 ${manifest.name} ${version} @ ${commit.slice(0, 7)}`)
      return 0
    }
    console.error(`index.json 未就绪：${mismatch}`)
    return 1
  }

  // The working tree is not what gets installed: the pinned commit's own manifest is.
  // Checking it here turns a mistake into a refusal instead of a silent bad release.
  if (options.verify) {
    const problem = pinnedManifestMismatch({
      version,
      engines: manifest.engines,
      manifest: readManifestAtCommit(commit, { cwd: root }),
    })
    if (problem !== undefined) {
      console.error(`索引未写入：${problem}。`)
      console.error('把版本号改动单独提交，再用 --commit <那个提交> 生成索引；确认无误后加 --no-verify。')
      return 1
    }
  }

  const existing = current.plugins?.find((member) => member.name === manifest.name)
    ?? pluginRecord({ name: manifest.name })
  const entry = {
    version,
    publishTimestamp: Number.isInteger(options.timestamp) ? options.timestamp : Math.floor(Date.now() / 1000),
    engines: manifest.engines ?? {},
    source: { type: 'git', url: REPOSITORY, commit },
  }
  const plugin = upsertVersion({ ...pluginRecord({ name: manifest.name }), ...existing }, entry)
  const next = buildIndex({
    plugin,
    title: current.title ?? { ...COPY.title },
    description: current.description,
  })
  const text = `${JSON.stringify(next, null, 2)}\n`
  if (options.write) {
    writeFileSync(indexPath, text)
    console.log(`已写入 index.json：${manifest.name} ${version} @ ${commit.slice(0, 7)}（共 ${plugin.versions.length} 个版本）`)
    return 0
  }
  process.stdout.write(text)
  return 0
}

// `pathToFileURL` is the only correct conversion: joining `file:///` by hand yields
// `file:////home/...` for a POSIX path, which never matches `import.meta.url`, so the
// script would exit 0 having done nothing — exactly what the release job hit.
const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error))
    process.exitCode = 2
  }
}
