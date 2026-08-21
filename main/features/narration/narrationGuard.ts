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

/**
 * True when a "name" is really a visual description. The cast registry is
 * permanent and keyed by name, so `White-haired elder` (registered live on
 * return-of-the-mad-demon ch.1) becomes a cast entry that never matches how the
 * story actually refers to anyone, and then gets fed to vision as a known
 * character forever after.
 *
 * The discriminator is capitalization, not a word blacklist: a real name or a
 * title used AS a name is capitalized throughout ("Mad Demon", "Officer of
 * Shining Light", "Jaha Lee"), while a description keeps its common nouns
 * lowercase ("White-haired elder", "the old man"). Connectors are allowed to
 * stay lowercase so multi-word titles survive.
 */
const NAME_CONNECTORS = new Set(['of', 'the', 'de', 'van', 'von', 'da', 'del', 'la', 'le', 'bin', 'al'])

export function looksLikeDescriptionNotName(name: string): boolean {
  const words = (name || '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  return words.some((w, i) => {
    const bare = w.replace(/[^A-Za-z-]/g, '')
    if (!bare) return false
    if (i > 0 && NAME_CONNECTORS.has(bare.toLowerCase())) return false
    return bare[0] === bare[0].toLowerCase()
  })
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
