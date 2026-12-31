import { join, resolve, sep } from 'node:path'

/**
 * Pure helpers for the model store: version comparison, on-disk layout, and
 * which version folders a fresh manifest makes stale. Electron-free (only
 * node:path) so tools/checks/models.check.ts can pin them under plain node —
 * store.ts owns everything that touches the filesystem or the network.
 */

// Numeric dot-by-dot compare, matching apps/api/src/routes/models.ts exactly
// (duplicated rather than shared: that file runs in a Worker, this in Node,
// and the two sides only need to agree on the rule, not the implementation).
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

export function isSafeSegment(value: unknown): value is string {
  return typeof value === 'string' && SAFE_SEGMENT.test(value) && !value.endsWith('.') && !WINDOWS_RESERVED.test(value)
}

function assertSafeSegment(label: string, value: unknown): asserts value is string {
  if (!isSafeSegment(value)) throw new Error(`invalid model ${label}: ${JSON.stringify(value)}`)
}

function assertUnderRoot(root: string, target: string): string {
  const base = resolve(root)
  const full = resolve(target)
  if (!full.startsWith(base + sep)) throw new Error(`model path escapes models root: ${full}`)
  return full
}

/** `<root>/<name>/<version>`. */
export function modelDir(root: string, name: string, version: string): string {
  assertSafeSegment('name', name)
  assertSafeSegment('version', version)
  return assertUnderRoot(root, join(root, name, version))
}

/** `<root>/<name>/<version>/<file>[.enc]` — the final (non-`.part`) path. */
export function modelFilePath(root: string, name: string, version: string, file: string, encrypted: boolean): string {
  assertSafeSegment('file', file)
  const dir = modelDir(root, name, version)
  return assertUnderRoot(root, join(dir, encrypted ? `${file}.enc` : file))
}

export type ModelUrlTarget = { kind: 'api'; path: string } | { kind: 'external'; url: string }

/**
 * Only an exact-origin match with the API gets the signed-in apiFetch (bearer
 * token + device id). Everything else is a plain external fetch, so a host
 * whose text merely starts with API_URL (attacker.example) never gets auth.
 */
export function modelUrlTarget(url: string, apiUrl: string): ModelUrlTarget {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`invalid model URL: ${url}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`unsupported model URL protocol: ${parsed.protocol}`)
  }
  const apiOrigin = new URL(apiUrl).origin
  if (parsed.origin === apiOrigin) return { kind: 'api', path: parsed.pathname + parsed.search }
  return { kind: 'external', url: parsed.toString() }
}

export interface VersionDir {
  name: string
  version: string
}

/**
 * Which on-disk `<name>/<version>` folders a manifest no longer names — for
 * the one-time prune on the first successful manifest of this process (see
 * store.ts). A folder that IS in the manifest is never returned here, so its
 * `.part` file (an in-progress download) survives untouched — that's what
 * lets a download resume instead of restarting after a prune.
 */
export function foldersToPrune(existing: VersionDir[], manifest: VersionDir[]): VersionDir[] {
  const keep = new Set(manifest.map((m) => `${m.name}@${m.version}`))
  return existing.filter((d) => !keep.has(`${d.name}@${d.version}`))
}
