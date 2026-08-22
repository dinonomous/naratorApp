import { z } from 'zod'
import { CHAPTER_OPEN_BLOCK, FINAL_CHECK, JSON_OUTPUT } from './common'
import { buildBatchPacingBrief, type PanelFactsLike } from './continuity'
import { getNarrationSystem } from './personality'

/**
 * Ported from `app/prompts/narration.py` — manga recap narration prompt
 * builder (personality voice + shared rules + mode DNA).
 */

/**
 * Mirrors panelVision.ts's `PanelVisionOutSchema`/`PanelVisionBatchSchema` —
 * field names stay snake_case since they're what tells Gemini which keys to
 * produce (see JSON_OUTPUT above, which describes these exact names/shape).
 * `emotion` stays a plain string, not a zod enum of the 5 canonical values:
 * `normalizeEmotion()` (narrationGuard.ts) already maps broader synonyms
 * ("determination"->"tension", "joy"->"hype", ...) onto the canonical set,
 * and a strict enum here would reject those synonyms as a validation
 * failure instead of letting the existing normalization handle them.
 * `chunks.min(1)`: the caller only reaches this prompt when the batch has
 * at least one meaningful panel, and CHANNEL_DNA_CORE's PANEL SKIP rule
 * requires an entry (narration: "") even for skip panels — a genuinely
 * empty array means the model failed the batch, not that it skipped it.
 */
export const NarrationChunkOutSchema = z.object({
  panel_id: z.number(),
  narration: z.string().default(''),
  emotion: z.string().default('neutral'),
  intensity: z.number().default(0),
  open_hook: z.string().default(''),
  resolved_hook: z.string().default(''),
})

/**
 * The narrator's cast-enrollment channel (see JSON_OUTPUT's NEW CAST block).
 * Defaults to [] so an older/terser response still parses — a batch that flags
 * nobody is the normal case, not a failure.
 */
export const NewCharacterOutSchema = z.object({
  name: z.string(),
  /** Candidate panels, best first — the enrollment step picks among them. */
  panel_ids: z.array(z.number()).default([]),
  note: z.string().default(''),
})

export const NarrationBatchSchema = z.object({
  chunks: z.array(NarrationChunkOutSchema).min(1),
  new_characters: z.array(NewCharacterOutSchema).default([]),
})

/**
 * Vision `environment` cue -> chapter tone bucket.
 *
 * Scanned in insertion order and the first hit wins (see buildToneBrief), so the
 * intimacy cues are deliberately listed FIRST: vision routinely writes
 * "Intimate, warm, and tense" for a charged romantic beat, and with `tense`
 * ahead of them that whole class of panel was being bucketed as dread. On
 * the-mafia-nanny-legacy ch.9, 13 panels' environment said "intimate" and 6 of
 * those also said "tense". `intimate` wasn't in this map at all.
 */
const MOOD_TONE_MAP: Record<string, string> = {
  intimate: 'romantic',
  intimacy: 'romantic',
  romantic: 'romantic',
  romance: 'romantic',
  tender: 'romantic',
  affection: 'romantic',
  flirt: 'romantic',
  longing: 'romantic',
  tense: 'tense',
  tension: 'tense',
  anxious: 'tense',
  suspense: 'tense',
  fear: 'tense',
  angry: 'action-heavy',
  aggressive: 'action-heavy',
  fight: 'action-heavy',
  action: 'action-heavy',
  excited: 'action-heavy',
  hype: 'action-heavy',
  sad: 'emotional',
  grief: 'emotional',
  melancholy: 'emotional',
  somber: 'emotional',
  comedic: 'comedic',
  humor: 'comedic',
  funny: 'comedic',
  lighthearted: 'comedic',
}

export interface SeriesContextLike {
  title?: string | null
  genre?: string | null
  defaultTone?: string | null
  userHints?: string | null
}

export function formatSeriesContext(meta: SeriesContextLike | null | undefined): string {
  if (!meta) return ''
  const parts: string[] = []
  const fields: [string, string | null | undefined][] = [
    ['Title', meta.title],
    ['Genre', meta.genre],
    ['Tone', meta.defaultTone],
    ['Notes', meta.userHints],
  ]
  for (const [label, val] of fields) {
    const trimmed = (val || '').trim()
    if (trimmed) parts.push(`${label}: ${trimmed}`)
  }
  return parts.join('\n')
}

export function formatResolvedCastFromStore(
  characters: { name: string; description?: string | null }[],
): string {
  if (characters.length === 0) return ''
  const lines: string[] = []
  for (const c of characters) {
    const name = (c.name || '').trim()
    if (!name) continue
    const display = name
      .split(' ')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
      .join(' ')
    const desc = (c.description || '').trim()
    lines.push(`- ${display}` + (desc ? `: ${desc}` : ''))
  }
  return lines.join('\n')
}

export interface ToneBriefPanelFacts {
  panelId: number
  scene?: string | null
  environment?: string | null
  isMeaningful?: boolean
}

export function buildToneBrief(
  panelFacts: ToneBriefPanelFacts[],
  options: {
    chapter?: number
    series?: { genre?: string | null; defaultTone?: string | null } | null
  } = {},
): string {
  const { chapter = 0, series } = options
  const lines: string[] = []

  if (series) {
    const genre = (series.genre || '').trim()
    const defaultTone = (series.defaultTone || '').trim()
    if (genre) lines.push(`Genre: ${genre}`)
    if (defaultTone) lines.push(`Chapter tone: ${defaultTone}`)
    else if (genre) lines.push(`Chapter tone: match ${genre} energy unless panel facts say otherwise`)
  }

  const meaningful = panelFacts.filter((pf) => pf.isMeaningful ?? true)
  const moodCounts: Record<string, number> = {}

  for (const pf of meaningful) {
    const env = (pf.environment || '').trim().toLowerCase()
    if (!env) continue
    for (const [cue, toneKey] of Object.entries(MOOD_TONE_MAP)) {
      if (env.includes(cue)) {
        moodCounts[toneKey] = (moodCounts[toneKey] || 0) + 1
        break
      }
    }
  }

  if (Object.keys(moodCounts).length > 0 && !lines.some((l) => l.startsWith('Chapter tone:'))) {
    const dominant = Object.entries(moodCounts).sort((a, b) => b[1] - a[1])[0][0]
    lines.push(`Chapter tone: ${dominant}`)
  }

  if (chapter) lines.push(`Chapter: ${chapter}`)

  // No "Beats: panel 1, panel 2, …" line here any more: it re-listed panel
  // numbers that are already in the facts JSON one block further down, so it
  // spent tokens telling the model something it was about to read anyway.

  return lines.join('\n') || 'Chapter tone: cinematic, emotionally invested — infer from panel facts.'
}

function seriesCastTemplate(seriesBlock: string, castBlock: string): string {
  return `## Series
${seriesBlock}

## Cast (only these names are permitted — no placeholders)
${castBlock}

Use ONLY names from Cast above when referring to characters by name.`
}

function dynamicPanelTemplate(p: {
  toneBrief: string
  memoryContext: string
  continuityHint: string
  priorPanelsBlock: string
  pacingBriefBlock: string
  characterContext: string
  factsJson: string
}): string {
  return `## Tone
${p.toneBrief}

## Prior context (pick up mid-beat if earned)
${p.memoryContext}
${p.continuityHint}

${p.priorPanelsBlock}

${p.pacingBriefBlock}

## Character arcs this batch
${p.characterContext}

## Panel facts (character_dialogue, scene, continuity, environment per panel)
${p.factsJson}`
}

/**
 * The panel-facts JSON the model reads. snake_case is the wire contract (the
 * prompt text refers to these exact key names), and building it is a prompt
 * concern, so it lives here rather than in the stage.
 *
 * This used to be the stage's job: narration.ts built the snake_case objects,
 * `JSON.stringify`d them, passed the string in, and this file `JSON.parse`d it
 * straight back and mapped it to camelCase to feed the pacing brief — a full
 * serialize/reparse round trip inside one process, plus a second facts type to
 * keep in sync. Taking the typed array directly deletes all of it.
 */
export interface NarrationPanelFacts extends PanelFactsLike {
  isMeaningful?: boolean
  extractionFailed?: boolean
  skipReason?: string | null
}

function toWireFacts(pf: NarrationPanelFacts): Record<string, unknown> {
  return {
    panel_id: pf.panelId,
    character_dialogue: pf.characterDialogue ?? '',
    scene: pf.scene ?? '',
    continuity: pf.continuity ?? '',
    environment: pf.environment ?? '',
    extraction_failed: pf.extractionFailed ?? false,
    is_meaningful: pf.isMeaningful ?? true,
    skip_reason: pf.skipReason ?? null,
  }
}

export interface BuildNarrationPromptOptions {
  seriesContext?: string
  resolvedCastContext?: string
  continuityHint?: string
  toneBrief?: string
  personalityMode?: string
  narrationPerson?: string | null
  isChapterOpen?: boolean
  priorPanelsBlock?: string
  pacingBriefBlock?: string
}

export function buildNarrationPrompt(
  memoryContext: string,
  characterContext: string,
  panelFacts: NarrationPanelFacts[],
  options: BuildNarrationPromptOptions = {},
): string {
  const {
    seriesContext = '',
    resolvedCastContext = '',
    continuityHint = '',
    toneBrief = '',
    personalityMode = 'ghost',
    narrationPerson = null,
    isChapterOpen = false,
    priorPanelsBlock = '',
    pacingBriefBlock = '',
  } = options

  const systemBlock = getNarrationSystem(personalityMode, narrationPerson)
  const seriesBlock = seriesContext.trim() || '(No series profile.)'
  const castBlock =
    resolvedCastContext.trim() || "(Cast unresolved — never use 'other' or 'unknown' as a name.)"

  const memoryParts: string[] = []
  if (memoryContext.trim()) memoryParts.push(memoryContext.trim())
  if (continuityHint.trim()) {
    memoryParts.push(`Continuity (phrasing — do not repeat these beats):\n${continuityHint.trim()}`)
  }
  const memoryBlock = memoryParts.join('\n') || '(Start of recap.)'

  const characterBlock = characterContext.trim() || '(No arc context.)'
  const toneBriefBlock = toneBrief.trim() || 'Infer from panel facts.'
  const priorBlock = priorPanelsBlock.trim()
  const factsJson = JSON.stringify(panelFacts.map(toWireFacts), null, 2)
  const pacingBlock =
    pacingBriefBlock.trim() ||
    (panelFacts.length > 0 ? buildBatchPacingBrief(panelFacts, personalityMode) : '')

  const openHint = isChapterOpen ? `\n\n${CHAPTER_OPEN_BLOCK}` : ''

  const seriesCast = seriesCastTemplate(seriesBlock, castBlock)
  const dynamicPanel = dynamicPanelTemplate({
    toneBrief: toneBriefBlock,
    memoryContext: memoryBlock,
    continuityHint: '',
    priorPanelsBlock: priorBlock,
    characterContext: characterBlock,
    factsJson,
    pacingBriefBlock: pacingBlock,
  })

  // FINAL_CHECK goes last, after the facts — see its header for why.
  return `${systemBlock}\n\n${JSON_OUTPUT}${openHint}\n\n${seriesCast}\n\n${dynamicPanel}\n\n${FINAL_CHECK}`
}
