import { z } from 'zod'
import { CHAPTER_OPEN_BLOCK, TAG_OUTPUT, getActivePersonBlock } from './common'
import { CONTRACT_TAIL, NARRATION_CONTRACT } from './contract'
import { HOUSE_STYLE_CHECK } from './houseStyle'
import { EMOTIONS } from '../pacing.config'
import type { PanelFactsLike } from './continuity'
import { getNarrationStyle, getNarrationStyleCheck, validateNarrationPerson, type CustomStyle } from './personality'
import { braceSpans } from '../tags'
// Relative, not ~/: tools/checks run this under plain node.
import { DEFAULT_LANGUAGE, getLanguage, type LanguageSpec } from '../../../shared/language'
import { firstSentence, segmentBoundary, splitSentences } from '../../../shared/language/text'

/**
 * Narration prompt builders: the contract (system) + a user message of tagged data (plan 33, P3).
 *
 * `narrate` is a plain-text call with zero panel structure, so it has no schema
 * here. `tag` is the schema-enforced one — see contract.ts (narrate's OUTPUT) and TAG_OUTPUT in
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
export function splitIntoSegments(text: string, lang: LanguageSpec = getLanguage(DEFAULT_LANGUAGE)): string[] {
  const t = text.trim()
  if (!t) return []
  // Never inside a name tag: its description is a phrase ("the man before the gate") the boundary would split.
  const spans = braceSpans(t)
  const inTag = (i: number) => spans.some(([a, b]) => i > a && i < b)
  const cuts = [0, ...[...t.matchAll(segmentBoundary(lang))].filter((m) => !inTag(m.index)).map((m) => m.index + m[0].length)]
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
export function dropRepeatedOpening(text: string, spokenSoFar: string[], lang: LanguageSpec = getLanguage(DEFAULT_LANGUAGE)): string {
  const recent = new Set(splitSentences(spokenSoFar.join(' '), lang).slice(-3).map(sentenceKey))
  let rest = text.trim()
  for (;;) {
    const first = firstSentence(rest, lang)
    if (!first) return rest
    const key = sentenceKey(first)
    if (key.split(' ').length < 3 || !recent.has(key)) return rest
    rest = rest.slice(first.length).trim()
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

/**
 * The series' registered names, for spelling only: one comma-separated line. Descriptions used to ride along for the
 * whole registry on every batch (~1.5k tokens); the batch's own people get theirs in <character_notes>.
 */
export function formatResolvedCastFromStore(characters: { name: string }[]): string {
  return characters
    .map((c) =>
      (c.name || '')
        .trim()
        .split(' ')
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
        .join(' '),
    )
    .filter(Boolean)
    .join(', ')
}

/** The prompt's data goes in XML-style tags so it reads as data, not as instructions (cleanNarrationText strips any the model echoes). */
const tagged = (name: string, body: string) => `<${name}>\n${body}\n</${name}>`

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
 * sits ~20k characters up in the contract, which a model loses by the facts (measured: GLM 5.3 wrote "the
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
  /** The creator's own voice, read when personalityMode is 'custom' (personality/index.ts seriesNarrator). */
  customStyle?: CustomStyle
  narrationPerson?: string | null
  isChapterOpen?: boolean
  priorPanelsBlock?: string
  /**
   * Target words per panel — the video's length dial (config.narrationWordsPerPanel).
   * Passed in rather than read here: core/config.ts touches electron at module
   * load, and this module has to stay importable by tools/checks/ under plain node.
   */
  wordsPerPanel?: number
}

/** One model call's messages: `system` is identical for every series and mode (cacheable), `user` carries the data. */
export interface PromptMessages {
  system: string
  user: string
}

export function buildNarrationPrompt(
  memoryContext: string,
  characterContext: string,
  panelFacts: NarrationPanelFacts[],
  options: BuildNarrationPromptOptions = {},
): PromptMessages {
  const {
    seriesContext = '',
    resolvedCastContext = '',
    continuityHint = '',
    personalityMode = '', // validateMode's default
    customStyle,
    narrationPerson = null,
    isChapterOpen = false,
    priorPanelsBlock = '',
    wordsPerPanel = 13,
  } = options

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
  const panelCount = panelFacts.length
  const wordBudget = Math.max(1, Math.round(panelCount * wordsPerPanel))
  // A ceiling as well as a target: told only "about N", models ran ~20% over (plan 33 A/B).
  const wordCeiling = Math.ceil(wordBudget * 1.1)

  // Stated with the facts, in words, because that is the unit being written.
  // A panel is on screen exactly as long as its line takes to say, so this is
  // the running time of this stretch of video, not a style preference.
  const length =
    `${panelCount} panels here. Write about ${wordBudget} words in total, and never more than ` +
    `${wordCeiling} — that is the running time of this stretch of video, not a suggestion.\n` +
    `Going over does not add detail, it adds minutes. Spend the budget where the chapter turns ` +
    `and buy it back on the panels that only hold or repeat: those are the ones to pass over ` +
    `entirely, and a batch where every single panel got a line is a batch that skipped nothing ` +
    `it should have.`

  const blocks = [
    tagged('style', getNarrationStyle(personalityMode, customStyle)),
    tagged('narration_person', getActivePersonBlock(validateNarrationPerson(narrationPerson, personalityMode))),
    tagged('series', seriesBlock),
    tagged(
      'cast',
      `${castBlock}

Match these spellings exactly when one of them appears. The list is built up over time and is
usually incomplete — often missing the character the chapter is actually about — so it is not the
limit of who you may name.`,
    ),
    tagged('story_so_far', `Pick up mid-beat if earned.\n${memoryBlock}`),
    tagged('character_notes', characterBlock),
  ]
  if (priorBlock) blocks.push(tagged('prior_panels', priorBlock))
  blocks.push(
    tagged('panel_facts', `Read this as source material for ONE story, not a list of things to answer.\n\n${factsBlock}`),
    tagged('length', length),
  )
  if (isChapterOpen) blocks.push(CHAPTER_OPEN_BLOCK)
  // CONTRACT_TAIL goes last, after the facts — see its header for why.
  blocks.push('Narrate the panel facts above as one continuous telling, in the voice of <style>.')
  // A custom style without the house style gets no house read-back either: it would check rules it never stated.
  if (!(personalityMode === 'custom' && customStyle && !customStyle.houseStyle)) blocks.push(HOUSE_STYLE_CHECK)
  const modeCheck = getNarrationStyleCheck(personalityMode)
  if (modeCheck) blocks.push(modeCheck)
  // Restated at the tail for the same reason as the checks: stated only in <length>, it was ignored.
  blocks.push(`Count your words before you return: no more than ${wordCeiling} in this batch.`, CONTRACT_TAIL)

  return { system: NARRATION_CONTRACT, user: blocks.join('\n\n') }
}

/**
 * The `tag` node's whole prompt: `narrate`'s finished prose plus the same panel
 * facts it read. The facts are needed in full here — aligning prose to panels
 * requires knowing what each panel shows, not just its mood. `openHooks` is the
 * flat list from story state, not the full memory/tone context.
 */
export function buildTagPrompt(narration: string, panelFacts: NarrationPanelFacts[], openHooks: string[] = []): PromptMessages {
  const hooksBlock =
    openHooks.length > 0 ? `### Open Story Threads\n${openHooks.map((h) => `- ${h}`).join('\n')}` : '### Open Story Threads\n(none)'

  const factsBlock = panelFacts.map(toFactsLine).join('\n\n')

  const numbered = splitIntoSegments(narration)
    .map((seg, i) => `${i + 1}. ${seg.trim()}`)
    .join('\n')

  const user = [tagged('open_threads', hooksBlock), tagged('narration_segments', numbered), tagged('panels', factsBlock)].join('\n\n')
  return { system: TAG_OUTPUT, user }
}
