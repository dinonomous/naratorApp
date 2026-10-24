import { z } from 'zod'
import { CHAPTER_OPEN_BLOCK, FINAL_CHECK, PROSE_OUTPUT, TAG_OUTPUT } from './common'
import { EMOTIONS } from '../pacing.config'
import type { PanelFactsLike } from './continuity'
import { getNarrationSystem } from './personality'
import { braceSpans } from '../tags'

/**
 * Narration prompt builders: personality voice + shared rules + mode DNA.
 *
 * `narrate` is a plain-text call with zero panel structure, so it has no schema
 * here. `tag` is the schema-enforced one — see PROSE_OUTPUT/TAG_OUTPUT in
 * common.ts for the split.
 */

/** Re-exported so the schema and the pacing table that consumes it cannot drift. */
export { EMOTIONS } from '../pacing.config'

export const TagChunkOutSchema = z.object({
  panel_id: z.number(),
  /**
   * 1-based inclusive range into the numbered segments of narrate's prose; 0 = nothing.
   * tag picks WHERE the cuts go, it never returns text — asked for the prose it
   * rewrote it (quotes added, third person flipped to first, words dropped), and
   * every one of those reached TTS as narration nobody wrote.
   */
  from: z.number().catch(0),
  to: z.number().catch(0),
  // `.catch` rather than `.default`: an off-list value must degrade to neutral,
  // not fail the whole batch's parse.
  emotion: z.enum(EMOTIONS).catch('neutral'),
  intensity: z.number().catch(0),
  open_hook: z.string().default(''),
  resolved_hook: z.string().default(''),
})

export const TagBatchSchema = z.object({
  chunks: z.array(TagChunkOutSchema).min(1),
})

/**
 * Cut narrate's prose into the smallest pieces a panel may be given.
 *
 * The boundaries ARE the "landable out loud" rule: each piece is spoken as its
 * own recording with silence after it, so a cut is only legal at a sentence end,
 * at a comma, or immediately before a joining word. Splitting here rather than
 * describing the rule to the model means an illegal cut cannot be expressed.
 *
 * Segments are contiguous slices, so joining any range reproduces the original
 * exactly — trailing whitespace included.
 */
/**
 * `।` (danda) and `॥` are the Devanagari sentence terminators — Hindi prose
 * ends most sentences with one and may never use a full stop at all. Without
 * them a whole Hindi batch is ONE segment, `tag` can only hand that single
 * range to one panel, and every other panel in the batch silently gets no
 * narration. The English joining words below are left as-is: a Hindi batch
 * already yields roughly one segment per sentence from the danda, which is the
 * granularity tag needs, and `\b` is ASCII-only so it cannot match after a
 * Devanagari word anyway.
 */
const SEGMENT_BOUNDARY = /(?<=[.!?,।॥])\s+|\s+(?=(?:and|but|so|then|before|until|which|when|because)\b)/gi

export function splitIntoSegments(text: string): string[] {
  const t = text.trim()
  if (!t) return []
  // Never inside a name tag: its description is a phrase ("the man before the gate") the boundary would split.
  const spans = braceSpans(t)
  const inTag = (i: number) => spans.some(([a, b]) => i > a && i < b)
  const cuts = [0, ...[...t.matchAll(SEGMENT_BOUNDARY)].filter((m) => !inTag(m.index)).map((m) => m.index + m[0].length)]
  return cuts.map((start, i) => t.slice(start, cuts[i + 1] ?? t.length)).filter((seg) => seg.trim())
}

/** Join a 1-based inclusive segment range. Out-of-range values yield ''. */
export function joinSegments(segments: string[], from: number, to: number): string {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) return ''
  return segments
    .slice(from - 1, Math.min(to, segments.length))
    .join('')
    .trim()
}

const sentenceKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * Drops a batch's opening sentences when they repeat the last ones already spoken.
 *
 * Each batch is shown the previous lines as continuity and told not to re-tell them; it still sometimes
 * restarts on the line it was given ("…the nation of fighters. The desert colony. | The desert colony. A
 * cave mouth…"), and since the batches are joined end to end the video says it twice. Only an exact repeat
 * (case and punctuation aside) of three words or more counts — a short "No." echoed for effect is left alone.
 */
export function dropRepeatedOpening(text: string, spokenSoFar: string[]): string {
  const recent = new Set(
    spokenSoFar
      .join(' ')
      .split(/(?<=[.!?।])\s+/)
      .slice(-3)
      .map(sentenceKey),
  )
  let rest = text.trim()
  for (;;) {
    const m = rest.match(/^.+?[.!?।](?=\s|$)/s)
    if (!m) return rest
    const key = sentenceKey(m[0])
    if (key.split(' ').length < 3 || !recent.has(key)) return rest
    rest = rest.slice(m[0].length).trim()
  }
}

export interface SeriesContextLike {
  title?: string | null
  genre?: string | null
  defaultTone?: string | null
  userHints?: string | null
}

export function formatSeriesContext(meta: SeriesContextLike | null | undefined, chapter = 0): string {
  const parts: string[] = []
  if (chapter) parts.push(`Chapter: ${chapter}`)
  if (!meta) return parts.join('\n')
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

export function formatResolvedCastFromStore(characters: { name: string; description?: string | null }[]): string {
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

function seriesCastTemplate(seriesBlock: string, castBlock: string): string {
  return `## Series
${seriesBlock}

## Cast (registered so far — not the full cast of this chapter)
${castBlock}

Match these spellings exactly when one of them appears. The list is built up over time and is
usually incomplete — often missing the character the chapter is actually about — so it is not the
limit of who you may name. Naming rules are under ONE NAME PER PERSON above.`
}

function dynamicPanelTemplate(p: {
  memoryContext: string
  priorPanelsBlock: string
  characterContext: string
  factsBlock: string
  wordBudget: number
  panelCount: number
}): string {
  const blocks = [`## Prior context (pick up mid-beat if earned)\n${p.memoryContext}`]
  if (p.priorPanelsBlock) blocks.push(p.priorPanelsBlock)
  blocks.push(`## Character arcs this batch\n${p.characterContext}`)
  blocks.push('## Panel facts — read this as source material for ONE story, not a list of things to answer\n' + p.factsBlock)
  // Stated with the facts, in words, because that is the unit being written.
  // A panel is on screen exactly as long as its line takes to say, so this is
  // the running time of this stretch of video, not a style preference.
  blocks.push(
    `## Length\n` +
      `${p.panelCount} panels here. Write about ${p.wordBudget} words in total — that is the ` +
      `running time of this stretch of video, not a suggestion.\n` +
      `Going over does not add detail, it adds minutes. Spend the budget where the chapter turns ` +
      `and buy it back on the panels that only hold or repeat: those are the ones to pass over ` +
      `entirely, and a batch where every single panel got a line is a batch that skipped nothing ` +
      `it should have.`,
  )
  return blocks.join('\n\n')
}

/**
 * The panel-facts block the model reads — flowing text, one paragraph per
 * panel, deliberately NOT a JSON array. The model mirrors the shape of what it
 * reads: 20 discrete JSON records got 20 self-contained captions back.
 */
export interface NarrationPanelFacts extends PanelFactsLike {
  isMeaningful?: boolean
  extractionFailed?: boolean
  skipReason?: string | null
}

/**
 * Vision's `#3` for an unnamed person, shown to the narrator already in tag form (`{#3}`). The rule to write tags
 * sits ~20k characters up in CHANNEL_DNA_CORE, which a model loses by the facts (measured: GLM 5.3 wrote "the
 * glasses boy" for `#10`); the syntax next to the data is what it copies.
 */
export function tagFacts(text: string): string {
  return text.replace(/(?<![{\w])#(\d+)\b/g, '{#$1}')
}

function toFactsLine(pf: NarrationPanelFacts): string {
  const parts = [`Panel ${pf.panelId}`]
  if (pf.scene) parts.push(`Scene: ${tagFacts(pf.scene)}`)
  if (pf.continuity) parts.push(`Continuity: ${tagFacts(pf.continuity)}`)
  if (pf.environment) parts.push(`Environment: ${tagFacts(pf.environment)}`)
  if (pf.characterDialogue) parts.push(`Dialogue: ${tagFacts(pf.characterDialogue)}`)
  if (pf.extractionFailed) parts.push(`(extraction failed${pf.skipReason ? `: ${pf.skipReason}` : ''})`)
  return parts.join('. ')
}

export interface BuildNarrationPromptOptions {
  seriesContext?: string
  resolvedCastContext?: string
  continuityHint?: string
  personalityMode?: string
  narrationPerson?: string | null
  isChapterOpen?: boolean
  priorPanelsBlock?: string
  /**
   * Target words per panel — the video's length dial (config.narrationWordsPerPanel).
   * Passed in rather than read here: core/config.ts touches electron at module
   * load, and this module has to stay importable by tools/checks/ under plain node.
   */
  wordsPerPanel?: number
  /** 'en' (default) or 'hi'. See LANGUAGE_BLOCK. Passed in, for the same reason. */
  language?: string
}

/**
 * Appended to the narrate prompt when the output language is not English.
 *
 * Only `narrate` is switched. `tag` keeps working in English because it never
 * writes text — it returns segment RANGES over narrate's prose, and the words
 * are joined from the source (see joinSegments). Translating the analysis pass
 * too would buy nothing and give a second place for the language to drift.
 *
 * The script instruction is not decoration: Bulbul is handed this text
 * verbatim, and it voices Devanagari. Romanised Hindi ("vah darwaaza kholta
 * hai") is read as English-looking letters and comes out mangled.
 */
export const LANGUAGE_BLOCK: Record<string, string> = {
  hi: `━━ LANGUAGE ━━
Write the narration in HINDI, in Devanagari script. Not English, not romanised Hindi.
End sentences with the danda (।), as normal Hindi prose does.
Keep character names, place names and sound effects as they appear in the panel facts —
transliterate them into Devanagari rather than translating them into Hindi words.
Everything else — the panel facts, the story context above — stays in English; only
what you WRITE is Hindi.`,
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
    personalityMode = '', // validateMode's default
    narrationPerson = null,
    isChapterOpen = false,
    priorPanelsBlock = '',
    wordsPerPanel = 13,
    language = 'en',
  } = options

  const systemBlock = getNarrationSystem(personalityMode, narrationPerson)
  const seriesBlock = seriesContext.trim() || '(No series profile.)'
  const castBlock = resolvedCastContext.trim() || '(No cast registered yet.)'

  const memoryParts: string[] = []
  if (memoryContext.trim()) memoryParts.push(memoryContext.trim())
  // The hint arrives self-headed (see continuityHint in the stage) — do NOT wrap it
  // in a "do not repeat these beats" header. It is the only place a character's
  // established name survives across batches, and framing it as a do-not-reuse list
  // made the narrator drop names it had been using for twenty panels.
  if (continuityHint.trim()) memoryParts.push(continuityHint.trim())
  const memoryBlock = memoryParts.join('\n') || '(Start of recap.)'

  const characterBlock = characterContext.trim() || '(No arc context.)'
  const priorBlock = priorPanelsBlock.trim()
  const factsBlock = panelFacts.map(toFactsLine).join('\n\n')

  const openHint = isChapterOpen ? `\n\n${CHAPTER_OPEN_BLOCK}` : ''

  const seriesCast = seriesCastTemplate(seriesBlock, castBlock)
  const dynamicPanel = dynamicPanelTemplate({
    memoryContext: memoryBlock,
    priorPanelsBlock: priorBlock,
    characterContext: characterBlock,
    factsBlock,
    panelCount: panelFacts.length,
    wordBudget: Math.max(1, Math.round(panelFacts.length * wordsPerPanel)),
  })

  // Late on purpose — a language instruction near the top gets buried under the
  // English facts block and the model drifts back to English mid-batch. Placed
  // just before FINAL_CHECK rather than after it, so FINAL_CHECK keeps the last
  // word (see its header for why that matters).
  const languageBlock = LANGUAGE_BLOCK[language] ? `\n\n${LANGUAGE_BLOCK[language]}` : ''

  // FINAL_CHECK goes last, after the facts — see its header for why.
  return `${systemBlock}\n\n${PROSE_OUTPUT}${openHint}\n\n${seriesCast}\n\n${dynamicPanel}${languageBlock}\n\n${FINAL_CHECK}`
}

/**
 * The `tag` node's whole prompt: `narrate`'s finished prose plus the same panel
 * facts it read. The facts are needed in full here — aligning prose to panels
 * requires knowing what each panel shows, not just its mood. `openHooks` is the
 * flat list from story state, not the full memory/tone context.
 */
export function buildTagPrompt(narration: string, panelFacts: NarrationPanelFacts[], openHooks: string[] = []): string {
  const hooksBlock =
    openHooks.length > 0 ? `### Open Story Threads\n${openHooks.map((h) => `- ${h}`).join('\n')}` : '### Open Story Threads\n(none)'

  const factsBlock = panelFacts.map(toFactsLine).join('\n\n')

  const numbered = splitIntoSegments(narration)
    .map((seg, i) => `${i + 1}. ${seg.trim()}`)
    .join('\n')

  return `${hooksBlock}\n\n${TAG_OUTPUT}\n\n## Narration segments\n${numbered}\n\n## Panels\n${factsBlock}`
}
