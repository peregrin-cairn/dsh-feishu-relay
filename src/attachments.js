import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

const FILE_PATTERN = /`([^`\s]+)`|(?:^|[\s(（])([\w./-]+\.(?:md|txt|json|ya?ml|js|mjs|cjs|ts|tsx|jsx|css|html|py|go|rs|java|sh|sql|toml|ini))(?=[\s)）,，。:：]|$)/g
const MAX_FILES = 3
const MAX_FILE_BYTES = 2 * 1024 * 1024

/**
 * Paths a Feishu card mentions that this workspace can actually serve.
 *
 * Only files inside `cwd` are eligible: the Feishu CLI takes a path relative to
 * its own working directory, so an absolute path or a `..` segment would reach
 * outside the workspace. Everything else is skipped.
 */
export function findWorkspaceFiles(text, cwd, { maxFiles = MAX_FILES, maxFileBytes = MAX_FILE_BYTES } = {}) {
  const found = []
  const seen = new Set()
  const fileLimit = Math.max(0, Math.floor(Number(maxFiles) || 0))
  const byteLimit = Math.max(0, Number(maxFileBytes) || 0)
  if (fileLimit === 0) return found
  let realRoot
  try { realRoot = realpathSync(cwd) } catch { realRoot = resolve(cwd) }
  for (const match of String(text ?? '').matchAll(FILE_PATTERN)) {
    const raw = (match[1] ?? match[2] ?? '').trim()
    if (raw === '' || seen.has(raw)) continue
    seen.add(raw)
    if (isAbsolute(raw) || raw.includes('..')) continue
    const absolute = resolve(cwd, raw)
    const inside = relative(cwd, absolute)
    if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) continue
    let size
    try {
      if (!existsSync(absolute)) continue
      const stat = statSync(absolute)
      if (!stat.isFile()) continue
      size = stat.size
      // A symlink inside the workspace may point anywhere; validate the resolved
      // target, not just the lexical relative path.
      const realFile = realpathSync(absolute)
      const insideReal = relative(realRoot, realFile)
      if (insideReal === '' || insideReal.startsWith('..') || isAbsolute(insideReal)) continue
      size = statSync(realFile).size
      // Send the canonical path relative to the real workspace root, not the raw
      // mention, so a symlink swapped in after validation is not followed by lark-cli.
      const canonicalRelative = relative(realRoot, realFile).split(sep).join('/')
      found.push({ absolute: realFile, relative: canonicalRelative, size, attached: byteLimit > 0 && size <= byteLimit })
      if (found.length >= fileLimit) break
    } catch { continue }
  }
  return found
}

export const ATTACHMENT_LIMITS = { MAX_FILES, MAX_FILE_BYTES }
