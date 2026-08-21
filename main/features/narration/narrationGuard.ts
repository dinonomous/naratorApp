import { cleanNarrationText } from './prompts/common'

/**
 * Ported from `app/utils/narration_guard.py`.
 */

// `warmth` is the one value that isn't in Python's original set. Without it the
// model had nowhere to put affection/fluster/intimacy and forced them into
// `tension`, which reads as dread through pacing.ts and the Ken Burns table —
// measured on the-mafia-nanny-legacy ch.9: 28 of 62 panels came back `tension`,
// including every romantic beat in the chapter.
const ALLOWED_EMOTIONS = new Set(['tension', 'sadness', 'hype', 'humor', 'warmth', 'neutral'])

// The model reaches for these on its own once the prompt gives it permission to
// register affection at all; map them rather than letting them fall to neutral.
const WARMTH_SYNONYMS = [
  'romance',
  'romantic',
  'affection',
  'affectionate',
  'tender',
  'tenderness',
  'intimate',
  'intimacy',
  'warm',
  'fond',
  'fondness',
  'flustered',
  'embarrassed',
  'longing',
  'love',
]

const BAD_NAME_RE = /\b(Other|Unknown)\b/
const PLACEHOLDER_NAME_RE = /\b(new\s+character(\s*\d+)?|unknown\s*\d+)\b/i

// Generic dramatic-filler templates that keep recurring across personality
// modes despite explicit prompt instruction not to use them — dropping the
// line is more reliable than another prompt rule (see Python's comment).
const CLICHE_FILLER_RE =
  /\b(the weight of|a sense of dread|the gravity of|a stark contrast|a stark reminder)\b/i

/**
 * The model periodically answers `intensity` on a 1-10 scale instead of the
 * documented 0.0-1.0, and the zod schema is a bare `z.number()` so nothing
 * rejects it. Observed live on return-of-the-mad-demon ch.1: 113 of 119 panels
 * came back 1.0-9.0. That is not a harmless unit — `applyChunkPacing` clamps
 * with `Math.min(1, …)`, so every one of those panels pinned to maximum
 * intensity, giving the whole chapter top voice tension and a pre-roll pause on
 * every line. A flattened chapter, from a silent unit mismatch.
 *
 * Rescale rather than clamp: a 6 meant "strong beat", and 0.6 preserves that,
 * where clamping to 1.0 destroys it. Values already in range pass untouched.
 */
export function normalizeIntensity(raw: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  if (n <= 1) return n
  if (n <= 10) return n / 10
  return 1
}

/** Casefold + collapse punctuation/whitespace, so OCR spacing noise doesn't cause a miss. */
function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

/**
 * True when a name the narrator flagged for the cast registry actually occurs
 * in the chapter's own text. This is the whole check — no word lists, no
 * capitalization rules, no language assumptions.
 *
 * The reasoning: a story refers to its characters by name out loud. If the
 * narrator proposes something the source never says, it invented a descriptor.
 * Verified against return-of-the-mad-demon ch.1's OCR, where the separation is
 * clean: "Mad Demon", "Officer of Shining Light", "Jaha Lee" and "Du Dun" all
 * appear; "White-haired elder" (which was wrongly registered) does not.
 *
 * An earlier version of this guard scored capitalization against a hardcoded
 * list of English/European name particles ("of", "the", "van", "de", ...). That
 * only worked because it happened to pass the handful of examples in front of
 * it, and it encoded English orthography into a tool for translated manhwa.
 * Deleted — match against the source text instead of against assumptions.
 */
export function nameAppearsInSource(name: string, sourceText: string): boolean {
  const needle = normalizeForMatch(name || '')
  if (!needle) return false
  return normalizeForMatch(sourceText || '').includes(needle)
}

export function normalizeEmotion(emotion: string): string {
  const e = (emotion || 'neutral').trim().toLowerCase()
  if (ALLOWED_EMOTIONS.has(e)) return e
  if (['determination', 'anger', 'intensity', 'fear'].includes(e)) return 'tension'
  if (e === 'joy') return 'hype'
  if (WARMTH_SYNONYMS.includes(e)) return 'warmth'
  return 'neutral'
}

/** True when pipeline placeholder names leaked into narration text. */
export function narrationContainsForbiddenNames(text: string): boolean {
  if (!text) return false
  return BAD_NAME_RE.test(text) || PLACEHOLDER_NAME_RE.test(text)
}

/**
 * Last-resort cleanup when vision still emitted a placeholder name. Only
 * matches capitalized "Other"/"Unknown" (name position) so ordinary
 * lowercase English like "into the unknown" survives.
 */
export function scrubForbiddenNames(text: string, replacements: string[]): string {
  if (!text) return text
  const primary = replacements[0] || 'someone'
  let out = text.replace(/\bOther\b/g, primary)
  out = out.replace(/\bUnknown\b/g, primary)
  out = out.replace(new RegExp(PLACEHOLDER_NAME_RE.source, 'gi'), primary)
  return out
}

/** True when the line leans on a generic dramatic-filler template instead of a concrete beat. */
export function narrationIsClicheFiller(text: string): boolean {
  return !!text && CLICHE_FILLER_RE.test(text)
}

/** Full post-process pass before persist/TTS. */
export function sanitizeNarration(text: string, knownNames: string[]): string {
  let out = cleanNarrationText(text)
  if (narrationContainsForbiddenNames(out)) out = scrubForbiddenNames(out, knownNames)
  if (narrationIsClicheFiller(out)) out = ''
  return out
}
