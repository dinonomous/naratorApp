/**
 * Builds the thumbnail HOOK PICK's real prompt for a chapter range from a COPY of app.db, in the shape
 * narrate-next.ts prints, so a Claude subagent (narrator-writer) can answer it. No model call.
 *
 *   pnpm exec tsc -p tools/evals/tsconfig.json
 *   node node_modules/.cache/evals/tools/evals/thumbnail-hook-ab.js --db /path/to/COPY-of-app.db --series <slug> --from 55 --to 60 --out <dir>
 *   node node_modules/.cache/evals/tools/evals/narrate-next.js thumb-<slug>-<from>-<to> 1 <outDir> <dir>/prompts.json
 *
 * The digest is built the way thumbnail.ts does (narration + vision joined per panel, THUMBNAIL_DIGEST_PANELS per
 * chapter), so the same script run before and after a prompt change is a fair A/B.
 */
import './plainMain'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '../../main/shared/db/schema'
import { setDb } from '../../main/shared/db/connection'
import { thumbnailConfig } from '../../main/core/config'
import { DEFAULT_LANGUAGE } from '../../main/shared/language'
import * as castRepo from '../../main/shared/db/repository/castMembers'
import * as chaptersRepo from '../../main/shared/db/repository/chapters'
import * as narrationResultsRepo from '../../main/shared/db/repository/narrationResults'
import * as seriesRepo from '../../main/shared/db/repository/series'
import * as visionResultsRepo from '../../main/shared/db/repository/visionResults'
import { buildDigest, buildHookPickPrompt, type ThumbnailPanelFacts } from '../../main/features/thumbnail/prompts'
import type { ChapterPrompts } from './narrateHarness'

const arg = (name: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing --${name}`)
  return process.argv[i + 1]
}
const dbPath = path.resolve(arg('db'))
const slug = arg('series')
const from = Number(arg('from'))
const to = Number(arg('to'))
const outDir = arg('out')
if (dbPath.startsWith(path.join(os.homedir(), '.config') + path.sep)) throw new Error('--db must be a COPY of app.db, not the live file')

setDb(drizzle(new Database(dbPath), { schema }))

const panels: ThumbnailPanelFacts[] = []
for (let n = from; n <= to; n++) {
  const chapter = chaptersRepo.getChapterByNumber(slug, n)
  if (!chapter) throw new Error(`no chapter ${n} in series "${slug}"`)
  const vision = new Map(visionResultsRepo.listLatestVisionResultsByChapter(chapter.id).map((v) => [v.panelIndex, v]))
  const narration = new Map(
    narrationResultsRepo.listLatestNarrationResultsByChapter(chapter.id, DEFAULT_LANGUAGE).map((r) => [r.panelIndex, r]),
  )
  for (const panelIndex of [...new Set([...vision.keys(), ...narration.keys()])].sort((a, b) => a - b)) {
    panels.push({
      chapterNumber: n,
      panelIndex,
      scene: vision.get(panelIndex)?.scene ?? null,
      environment: vision.get(panelIndex)?.environment ?? '',
      narration: narration.get(panelIndex)?.text ?? '',
      emotion: narration.get(panelIndex)?.emotion ?? '',
    })
  }
}

const digest = buildDigest({
  seriesSlug: slug,
  series: seriesRepo.getSeries(slug),
  characters: castRepo.listCastMembersBySeries(slug),
  panels,
  panelsPerChapter: thumbnailConfig.digestPanels,
})
const prompt = buildHookPickPrompt(digest)

const out: ChapterPrompts[] = [
  {
    id: `thumb-${slug}-${from}-${to}`,
    series: slug,
    chapterNumber: from,
    mode: 'thumbnail-hook',
    sampling: { temperature: 0, topK: 0, topP: 1 },
    seedSpokenSoFar: [],
    batches: [{ batch: 1, panelIds: [], wordBudget: 0, prompt }],
  },
]
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'prompts.json'), JSON.stringify(out, null, 2))
console.log(
  `${out[0].id}: ${panels.length} panels, digest ${digest.length} chars, prompt ${prompt.length} chars -> ${path.join(outDir, 'prompts.json')}`,
)
