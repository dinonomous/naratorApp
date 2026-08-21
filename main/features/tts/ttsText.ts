/**
 * Ported from `app/services/tts_service.py`'s `_expand_titles_for_speech` and
 * `KokoroTTSService._transform_prosody` — TTS-only text transforms, applied
 * on top of `cleanNarrationText` (main/features/narration/prompts/common.ts) right before
 * synthesis. They never touch the stored/displayed narration text.
 */

const TITLE_ABBREVIATIONS: Record<string, string> = {
  'Mr.': 'Mister',
  'Mrs.': 'Missus',
  'Ms.': 'Miss',
  'Dr.': 'Doctor',
  'Prof.': 'Professor',
  'Jr.': 'Junior',
  'Sr.': 'Senior',
}

const TITLE_ABBREV_RE = new RegExp(
  '\\b(' + Object.keys(TITLE_ABBREVIATIONS).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')',
  'g',
)

/**
 * Spells out title abbreviations before TTS only. Kokoro's phonemizer treats
 * the period in "Mr." as a sentence end and inserts a false pause.
 */
export function expandTitlesForSpeech(text: string): string {
  return text.replace(TITLE_ABBREV_RE, (m) => TITLE_ABBREVIATIONS[m])
}

const PROSODY_RE = /\[([^\]]+)\]\(([+-]?\d+)\)/g

/** `[phrase](weight)` stress markup -> ellipsis / parens / passthrough, by weight. */
export function transformProsody(text: string): string {
  return text.replace(PROSODY_RE, (_match, phraseRaw: string, weightRaw: string) => {
    const phrase = phraseRaw.trim()
    const weight = parseInt(weightRaw, 10)
    if (weight >= 2) return `${phrase}...`
    if (weight === 1) return phrase
    if (weight <= -1) return `(${phrase})`
    return phrase
  })
}
