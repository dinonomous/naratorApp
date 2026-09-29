/**
 * Fails when a compiled `.js` sits beside a `.ts` source in main/.
 *
 * Webpack resolves `.js` before `.ts`, so `import './faceVector'` silently
 * picks the stale artifact — and a CommonJS one at that, whose named exports
 * do not survive the harmony import. It cost a whole pipeline run: castId
 * detected 0 faces across 65 panels with "fromBlob is not a function", while
 * typecheck and every other check stayed green, because tsc reads the .ts.
 *
 * Emitted by running `tsc` on a file that imports into main/ without an
 * `--outDir`. The repo never commits compiled output under main/.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

function findFiles(dir: string, match: (name: string) => boolean, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) findFiles(full, match, found)
    else if (match(entry.name)) found.push(full)
  }
  return found
}

/** Walks up to the repo root. A fixed `../../../..` encodes the compiled
 *  output's depth under node_modules/.cache — the trap findMigrationsFolder
 *  in db.check.ts exists to avoid. */
function repoRoot(): string {
  let dir = __dirname
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'main'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`could not locate the repo root from ${__dirname}`)
}

const mainDir = path.join(repoRoot(), 'main')
const stray = findFiles(mainDir, (n) => n.endsWith('.js')).map((p) => path.relative(mainDir, p))

assert.deepEqual(stray, [], `compiled .js under main/ shadows its .ts source:\n  ${stray.join('\n  ')}`)

// `@/` resolves in apps/desktop/tsconfig.json (so the shadcn CLI, run from apps/desktop, can
// place renderer files) — which means nothing stops main/ importing renderer code but this.
const rendererImports = findFiles(mainDir, (n) => /\.tsx?$/.test(n)).filter((p) =>
  /from\s+['"]@\//.test(fs.readFileSync(p, 'utf8')),
)
assert.deepEqual(
  rendererImports.map((p) => path.relative(mainDir, p)),
  [],
  'main/ must never import the renderer (`@/…`); use `~/…` for main code',
)
console.log('noStrayJs.check.ts OK')
