/**
 * Builds the narrate prompts for the two saved baselines, using the app's own prompt
 * code (buildNarrationPrompt, formatPriorPanelsBlock, per-mode sampling) and batching
 * (20 panels, meaningful only). Writes tools/baselines/narrate-prompts.json.
 *
 *   pnpm exec tsc -p tools/evals/tsconfig.json && node node_modules/.cache/evals/tools/evals/narrate-prompts.js
 *
 * Approximations, identical for every model so the comparison stays fair: story memory is
 * rebuilt from saved state (chapter summaries 34-36 are exact; the running summary is the
 * post-ch37 one), and open hooks follow the BASELINE's tags rather than each model's own.
 */
import fs from 'node:fs'
import path from 'node:path'
import { buildNarrationPrompt, formatResolvedCastFromStore, formatSeriesContext } from '../../main/features/narration/prompts/narration'
import { formatPriorPanelsBlock, type VisionPanelFacts } from '../../main/features/narration/prompts/continuity'
import { getNarrationSampling, validateMode, validateNarrationPerson } from '../../main/features/narration/prompts/personality'
import { SENTINEL, continuityHint, type ChapterPrompts } from './narrateHarness'
import { defaultDbPath } from './dbPath'

const { DatabaseSync } = require('node:sqlite')
const db = new DatabaseSync(defaultDbPath(), { readOnly: true })
const BATCH = 20 // config.narrationBatchSize
const WORDS_PER_PANEL = 13 // config.narrationWordsPerPanel

interface Baseline {
  series: { slug: string; title: string; genre: string; tone: string; hints: string; mode: string; person: string }
  chapter: { id: number; number: number }
  inputs: {
    visionFacts: {
      panels: {
        panelIndex: number
        scene: string
        continuity: string
        environment: string
        characterDialogue: string
        isMeaningful: boolean
      }[]
    }
    cast: { name: string; description: string }[]
    memory?: {
      chapterSummaries34to36: { n: number; text: string }[]
      ch36LastTwentyChunks: { text: string }[]
      storyStateNow: { state_json: string }
    }
  }
  variants: { panels: { panelIndex: number; openHook?: string | null; resolvedHook?: string | null }[] }[]
}

function memoryContext(total: string, summaries: { n: number; text: string }[], hooks: string[]): string {
  const parts = ['## Memory Context', '', `### Total Story Summary\n${total || 'This is the beginning.'}`, '']
  if (summaries.length > 0) parts.push('### Previous Chapter Summaries', ...summaries.map((s) => `Chapter ${s.n}: ${s.text}`), '')
  if (hooks.length > 0) parts.push('### Open Story Threads', ...hooks.map((h) => `- ${h}`))
  return parts.join('\n')
}

function build(id: string, file: string): ChapterPrompts {
  const b: Baseline = JSON.parse(fs.readFileSync(path.join('tools/baselines', file), 'utf8'))
  const mode = validateMode(b.series.mode)
  const person = validateNarrationPerson(b.series.person, mode)
  const facts: VisionPanelFacts[] = b.inputs.visionFacts.panels
    .map((p) => ({
      panelId: p.panelIndex,
      scene: p.scene,
      continuity: p.continuity,
      environment: p.environment,
      characterDialogue: p.characterDialogue,
      isMeaningful: p.isMeaningful,
      extractionFailed: false,
      skipReason: null,
    }))
    .sort((x, y) => x.panelId - y.panelId)

  const mem = b.inputs.memory
  const state = mem ? JSON.parse(mem.storyStateNow.state_json) : { totalSummary: '', openHooks: [] }
  let hooks: string[] = mem ? [...state.openHooks] : []
  const seed = mem ? mem.ch36LastTwentyChunks.map((c) => c.text) : []
  const hookEvents = new Map(b.variants[0].panels.map((p) => [p.panelIndex, p]))

  const dbIdByIndex = new Map<number, number>(
    db
      .prepare('SELECT panel_index i, id FROM panels WHERE chapter_id = ?')
      .all(b.chapter.id)
      .map((r: { i: number; id: number }) => [r.i, r.id]),
  )
  const faceNames = db.prepare("SELECT DISTINCT name FROM panel_faces WHERE panel_id = ? AND name IS NOT NULL AND name <> ''")
  const castByName = new Map(b.inputs.cast.map((c) => [c.name.toLowerCase(), c]))
  const resolvedCast = formatResolvedCastFromStore(b.inputs.cast)

  let system = ''
  const batches: ChapterPrompts['batches'] = []
  for (let i = 0; i < facts.length; i += BATCH) {
    const batchFacts = facts.slice(i, i + BATCH)
    const meaningful = batchFacts.filter((f) => f.isMeaningful)
    if (meaningful.length === 0) continue
    const names = new Set<string>()
    for (const f of meaningful) for (const r of faceNames.all(dbIdByIndex.get(f.panelId))) names.add(String(r.name).toLowerCase())
    const cards = [...names]
      .flatMap((n) => {
        const c = castByName.get(n)
        return c ? [`${c.name.toUpperCase()}: ${(c.description || 'appearance not yet described').trim()}`] : []
      })
      .join('\n\n')
    const first = batches.length === 0
    const { system: sys, user: prompt } = buildNarrationPrompt(
      memoryContext(state.totalSummary, mem?.chapterSummaries34to36 ?? [], hooks),
      cards ? `## Known Characters\n${cards}` : '',
      meaningful,
      {
        seriesContext: formatSeriesContext(
          { title: b.series.title, genre: b.series.genre, defaultTone: b.series.tone, userHints: b.series.hints },
          b.chapter.number,
        ),
        resolvedCastContext: resolvedCast,
        continuityHint: first ? continuityHint(seed) : SENTINEL,
        personalityMode: mode,
        narrationPerson: person,
        isChapterOpen: meaningful[0].panelId === 1,
        priorPanelsBlock: formatPriorPanelsBlock(facts, meaningful[0].panelId),
        wordsPerPanel: WORDS_PER_PANEL,
      },
    )
    system = sys
    batches.push({
      batch: batches.length + 1,
      panelIds: meaningful.map((f) => f.panelId),
      wordBudget: Math.round(meaningful.length * WORDS_PER_PANEL),
      prompt,
    })
    for (const f of meaningful) {
      const ev = hookEvents.get(f.panelId)
      if (ev?.openHook && !hooks.includes(ev.openHook)) hooks = [...hooks, ev.openHook]
      if (ev?.resolvedHook) hooks = hooks.filter((h) => !h.toLowerCase().includes(ev.resolvedHook!.toLowerCase()))
    }
  }
  return {
    id,
    series: b.series.slug,
    chapterNumber: b.chapter.number,
    mode,
    sampling: getNarrationSampling(mode),
    seedSpokenSoFar: seed,
    system,
    batches,
  }
}

const out = [
  build('mad-demon-ch1-riot', 'narration-mad-demon-ch1-riot.json'),
  build('mafia-nanny-ch37-witness', 'narration-mafia-nanny-ch37-witness.json'),
]
fs.writeFileSync('tools/baselines/narrate-prompts.json', JSON.stringify(out, null, 2))
for (const c of out)
  console.log(
    c.id,
    'mode',
    c.mode,
    JSON.stringify(c.sampling),
    'batches',
    c.batches.map((x) => `${x.panelIds.length}p/${x.prompt.length}ch`).join(' '),
    'seed lines',
    c.seedSpokenSoFar.length,
  )
