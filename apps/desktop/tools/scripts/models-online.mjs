// Release gate: every model this build loads (ml/workerPool.ts MODEL_FILES) must be downloadable from
// production for this build's version (package.json), or the build fails. The installer ships no models,
// so a build whose model was never published (`pnpm -C apps/api publish:model … --remote`) installs fine
// and then waits forever for a download that doesn't exist.
//
// Reads prod D1 with the same rule the Worker uses (services/models.ts getManifest: active, min_app <= app;
// MIN_APP_VERSION below the app). A row is only inserted after its R2 upload completes, so a row is the
// file. An external URL (Kokoro on GitHub) is checked with a HEAD. Needs CLOUDFLARE_API_TOKEN +
// CLOUDFLARE_ACCOUNT_ID and apps/api installed (for wrangler). Run from anywhere.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareVersions } from '../../main/features/models/layout.ts'

const desktop = join(import.meta.dirname, '..', '..')
const api = join(desktop, '..', 'api')
const appVersion = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')).version

const pool = readFileSync(join(desktop, 'main', 'ml', 'workerPool.ts'), 'utf8')
const block = pool.match(/export const MODEL_FILES = \{([\s\S]*?)\} as const/)?.[1]
if (!block) throw new Error('models-online: MODEL_FILES not found in main/ml/workerPool.ts')
const names = [...block.matchAll(/^\s*'?([\w-]+)'?\s*:/gm)].map((m) => m[1])

const minApp = readFileSync(join(api, 'wrangler.toml'), 'utf8').match(
  /\[env\.production\.vars\][\s\S]*?MIN_APP_VERSION\s*=\s*"([^"]+)"/,
)?.[1]
if (!minApp) throw new Error('models-online: [env.production.vars] MIN_APP_VERSION not found in apps/api/wrangler.toml')

const out = execFileSync(
  'pnpm',
  [
    'exec',
    'wrangler',
    'd1',
    'execute',
    'narator',
    '--remote',
    '--env',
    'production',
    '--json',
    '--command',
    'SELECT name, version, min_app_version, r2_key, url FROM model_versions WHERE active = 1',
  ],
  { cwd: api, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
)
const rows = JSON.parse(out)[0].results

const problems = []
if (compareVersions(appVersion, minApp) < 0) problems.push(`app ${appVersion} is below prod MIN_APP_VERSION ${minApp}`)
for (const name of names) {
  const newest = rows
    .filter((r) => r.name === name && compareVersions(appVersion, r.min_app_version) >= 0)
    .sort((a, b) => compareVersions(b.version, a.version))[0]
  if (!newest) {
    problems.push(`${name}: no active version for app ${appVersion} — publish it with --min-app ${appVersion} or lower`)
    continue
  }
  if (!newest.r2_key) {
    const res = await fetch(newest.url, { method: 'HEAD', redirect: 'follow' }).catch((e) => ({ ok: false, status: e.message }))
    if (!res.ok) {
      problems.push(`${name}@${newest.version}: ${newest.url} answered ${res.status}`)
      continue
    }
  }
  console.log(`ok ${name}@${newest.version}`)
}

if (problems.length) {
  console.error(`\nmodels-online: ${problems.length} problem(s) for app ${appVersion}:\n  ${problems.join('\n  ')}`)
  console.error('Runbook: docs/INFRA.md "Publishing models".')
  process.exit(1)
}
console.log(`models-online: all ${names.length} models downloadable for app ${appVersion}`)
