import { join } from 'node:path'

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

/** `<root>/<name>/<version>`. */
export function modelDir(root: string, name: string, version: string): string {
  return join(root, name, version)
}

/** `<root>/<name>/<version>/<file>[.enc]` — the final (non-`.part`) path. */
export function modelFilePath(root: string, name: string, version: string, file: string, encrypted: boolean): string {
  return join(modelDir(root, name, version), encrypted ? `${file}.enc` : file)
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
