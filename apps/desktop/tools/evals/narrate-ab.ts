/**
 * Builds one chapter's narrate prompts exactly as narrationStage does (main/features/narration/narration.ts),
 * from a COPY of app.db, and writes them as ChapterPrompts[] for narrate-next.ts. No model call.
 *
 *   pnpm exec tsc -p tools/evals/tsconfig.json
 *   node node_modules/.cache/evals/tools/evals/narrate-ab.js --db /path/to/COPY-of-app.db --series <slug> --chapter <N> --out <dir>
 *   node node_modules/.cache/evals/tools/evals/narrate-next.js <slug>-ch<N> <batch> <outDir> <dir>/prompts.json
 *
 * Every input comes from the app's own functions (repositories, storyMemory, formatSeriesContext,
 * buildNarrationPrompt, ...). The one copy is continuityHint: it is private to narration.ts, so batch 1 uses
 * narrateHarness's copy; later batches carry SENTINEL, which narrate-next fills from the writer's own prose.
 * Skips a batch the stage skips (no panel that is meaningful and not text-only).
 * --mode <ghost|herald|witness|descent|riot> overrides the series' mode, to test a mode on another series' chapter.
 * --person <third|first|interior_peaks> overrides the series' narration person.
 * --style-file <path> [--no-house] tests a custom narrator style (mode 'custom') without saving it to the series.
 */
import './plainMain'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '../../main/shared/db/schema'
import { setDb } from '../../main/shared/db/connection'
import { config } from '../../main/core/config'
import * as castRepo from '../../main/shared/db/repository/castMembers'
import * as chaptersRepo from '../../main/shared/db/repository/chapters'
import * as panelsRepo from '../../main/shared/db/repository/panels'
import * as seriesRepo from '../../main/shared/db/repository/series'
import * as visionResultsRepo from '../../main/shared/db/repository/visionResults'
import { TEXT_ONLY_MODEL } from '../../main/shared/db/repository/visionResults'
import * as storyMemory from '../../main/features/narration/memory/storyMemory'
import { formatPriorPanelsBlock, type VisionPanelFacts } from '../../main/features/narration/prompts/continuity'
import { buildNarrationPrompt, formatResolvedCastFromStore, formatSeriesContext } from '../../main/features/narration/prompts/narration'
import {
  getNarrationSampling,
  seriesNarrator,
  validateMode,
  validateNarrationPerson,
} from '../../main/features/narration/prompts/personality'
import { SENTINEL, continuityHint, type ChapterPrompts } from './narrateHarness'

const arg = (name: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing --${name}`)
  return process.argv[i + 1]
}
const dbPath = path.resolve(arg('db'))
const slug = arg('series')
const chapterNumber = Number(arg('chapter'))
const outDir = arg('out')
if (dbPath.startsWith(path.join(os.homedir(), '.config') + path.sep)) throw new Error('--db must be a COPY of app.db, not the live file')

setDb(drizzle(new Database(dbPath), { schema }))

const chapter = chaptersRepo.getChapterByNumber(slug, chapterNumber)
if (!chapter) throw new Error(`no chapter ${chapterNumber} in series "${slug}"`)
const series = seriesRepo.getSeries(slug)
const panels = panelsRepo.listPanelsByChapter(chapter.id)
const panelIndexToDbId = new Map(panels.map((p) => [p.panelIndex, p.id]))

const visionRows = visionResultsRepo.listLatestVisionResultsByChapter(chapter.id)
const panelFacts: VisionPanelFacts[] = visionRows
  .map((v) => ({
    panelId: v.panelIndex,
    characterDialogue: v.characterDialogue ?? '',
    scene: v.scene ?? '',
    continuity: v.continuity ?? '',
    environment: v.environment ?? '',
    isMeaningful: v.isMeaningful,
    extractionFailed: v.extractionFailed,
    skipReason: v.skipReason,
  }))
  .sort((a, b) => a.panelId - b.panelId)
if (panelFacts.length === 0) throw new Error(`chapter ${chapterNumber} has no vision results`)

const textOnly = new Set([
  ...panels.filter((p) => p.textOnly).map((p) => p.panelIndex),
  ...visionRows.filter((v) => v.model === TEXT_ONLY_MODEL).map((v) => v.panelIndex),
])

const modeArg = process.argv.indexOf('--mode')
const styleArg = process.argv.indexOf('--style-file')
const { mode, customStyle } =
  styleArg > 0
    ? seriesNarrator({
        narratorMode: 'custom',
        narratorStyle: fs.readFileSync(process.argv[styleArg + 1], 'utf8'),
        narratorHouseStyle: !process.argv.includes('--no-house'),
      })
    : modeArg > 0
      ? { mode: validateMode(process.argv[modeArg + 1]), customStyle: undefined }
      : seriesNarrator(series)
const personArg = process.argv.indexOf('--person')
const narrationPerson = validateNarrationPerson(personArg > 0 ? process.argv[personArg + 1] : series?.narrationPerson, mode)
const resolvedCast = formatResolvedCastFromStore(castRepo.listCastMembersBySeries(slug))
const seedSpokenSoFar = storyMemory.lastLinesBefore(slug, chapterNumber)

let system: string | undefined
const batches: ChapterPrompts['batches'] = []
const size = config.narrationBatchSize
for (let i = 0; i < panelFacts.length; i += size) {
  const meaningful = panelFacts.slice(i, i + size).filter((pf) => pf.isMeaningful)
  if (!meaningful.some((pf) => !textOnly.has(pf.panelId))) continue

  const memoryContext = storyMemory.getNarrationContext(slug, chapterNumber)
  const batchPanelDbIds = meaningful.map((pf) => panelIndexToDbId.get(pf.panelId)).filter((id): id is number => id !== undefined)
  const cards = storyMemory.characterCards(slug, castRepo.listCastMembersOnPanels(slug, batchPanelDbIds), chapterNumber)

  const built = buildNarrationPrompt(memoryContext, cards ? `## Known Characters\n${cards}` : '', meaningful, {
    seriesContext: formatSeriesContext(series, chapterNumber),
    resolvedCastContext: resolvedCast,
    continuityHint: batches.length === 0 ? continuityHint(seedSpokenSoFar) : SENTINEL,
    personalityMode: mode,
    customStyle,
    narrationPerson,
    isChapterOpen: meaningful[0].panelId === 1,
    priorPanelsBlock: formatPriorPanelsBlock(panelFacts, meaningful[0].panelId),
    wordsPerPanel: config.narrationWordsPerPanel,
  })
  system = built.system
  batches.push({
    batch: batches.length + 1,
    panelIds: meaningful.map((pf) => pf.panelId),
    wordBudget: Math.round(meaningful.length * config.narrationWordsPerPanel),
    prompt: built.user,
  })
  console.log(
    `batch ${batches.length}: ${meaningful.length} panels (${meaningful[0].panelId}-${meaningful.at(-1)!.panelId}), ${built.system.length} system + ${built.user.length} user chars`,
  )
}

const out: ChapterPrompts[] = [
  {
    id: `${slug}-ch${chapterNumber}`,
    series: slug,
    chapterNumber,
    mode,
    sampling: getNarrationSampling(mode),
    seedSpokenSoFar,
    system,
    batches,
  },
]
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'prompts.json'), JSON.stringify(out, null, 2))
console.log(
  `${out[0].id} mode ${mode}: ${batches.length} batches, ${seedSpokenSoFar.length} seed lines -> ${path.join(outDir, 'prompts.json')}`,
)
