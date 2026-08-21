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
