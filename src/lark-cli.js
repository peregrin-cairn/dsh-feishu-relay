/**
 * Locates the `lark-cli` executable that `@deepseek-ai/dsh-feishu` installs.
 *
 * The plugin itself never installs or downloads the CLI: it only follows the
 * layout that plugin produces, so a profile that bundles it needs no path
 * configuration. An explicit `larkCli` setting always wins.
 */
import { accessSync, constants, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'

/** Executable name `@larksuite/cli` installs for this platform. */
export function executableName(platform = process.platform) {
  return platform === 'win32' ? 'lark-cli.exe' : 'lark-cli'
}

/**
 * Resolves a package's manifest from an anchor file.
 *
 * `anchor` only has to be an absolute path: Node walks its directories looking
 * for `node_modules`, so the file itself need not exist. Returns `undefined`
 * instead of throwing when the package cannot be resolved.
 */
export function resolveManifest(anchor, spec) {
  try {
    return createRequire(anchor).resolve(spec)
  } catch {
    return undefined
  }
}

/** Whether `path` is an executable regular file; any fs error counts as unusable. */
export function isUsable(path) {
  try {
    if (typeof path !== 'string' || path === '' || !isAbsolute(path)) return false
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Picks the CLI executable.
 *
 * @param configured - the `larkCli` setting, possibly empty.
 * @param anchors - absolute paths to resolve packages from, most specific first.
 * @returns `{ path, source }` on success — `source` is `'config'` for the explicit
 *   setting or `anchor:<anchor path>` naming the anchor that resolved it — and
 *   `{ reason }` otherwise. The anchor is reported because several profiles and a
 *   checkout can each carry a CLI, and a bare "profile" label hides which one won.
 */
export function resolveLarkCli({
  configured,
  anchors = [],
  platform = process.platform,
  usable = isUsable,
  manifest = resolveManifest,
} = {}) {
  const exe = executableName(platform)
  const explicit = String(configured ?? '').trim()
  if (explicit !== '') {
    // A configured path is a statement of intent: never silently fall through to
    // a different CLI when it does not work.
    return usable(explicit) ? { path: explicit, source: 'config' } : { reason: 'explicit-invalid' }
  }
  // Anchors that are not absolute cannot anchor anything, so a list of only
  // relative entries is the same situation as no profile at all.
  const roots = anchors.filter(anchor => typeof anchor === 'string' && isAbsolute(anchor))
  if (roots.length === 0) return { reason: 'no-profile' }

  let seenPackage = false
  for (const anchor of roots) {
    const dsh = manifest(anchor, '@deepseek-ai/dsh-feishu/package.json')
    const manifestPath = dsh === undefined
      ? manifest(anchor, '@larksuite/cli/package.json')
      : manifest(dsh, '@larksuite/cli/package.json')
    if (manifestPath === undefined) continue
    seenPackage = true
    const candidate = join(dirname(manifestPath), 'bin', exe)
    if (usable(candidate)) return { path: candidate, source: `anchor:${anchor}` }
  }
  return { reason: seenPackage ? 'not-executable' : 'no-package' }
}
