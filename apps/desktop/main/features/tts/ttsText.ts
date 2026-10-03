/**
 * TTS-only text transforms, applied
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
  '\\b(' +
    Object.keys(TITLE_ABBREVIATIONS)
      .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|') +
    ')',
  'g',
)

/**
 * Spells out title abbreviations before TTS only. Kokoro's phonemizer treats
 * the period in "Mr." as a sentence end and inserts a false pause.
 */
export function expandTitlesForSpeech(text: string): string {
  return text.replace(TITLE_ABBREV_RE, (m) => TITLE_ABBREVIATIONS[m])
}

/**
 * Splits text to fit a backend's per-request character limit, preferring
 * sentence ends. Only the remote TTS path needs it (Bulbul caps a request at
 * 2500 characters); Kokoro has no such limit.
 *
 * A single sentence longer than the limit is hard-cut rather than dropped:
 * losing a panel's narration silently is worse than an audible seam, and
 * rejecting it fails the panel outright.
 */
export function splitForTts(text: string, maxChars: number): string[] {
  if (!text.trim()) return []
  if (text.length <= maxChars) return [text]

  const parts: string[] = []
  let current = ''

  // `।`/`॥` are Devanagari sentence ends — without them Hindi text has no
  // boundary to prefer and every split becomes a hard cut mid-sentence.
  for (const sentence of text.split(/(?<=[.!?…।॥])\s+/)) {
    for (let i = 0; i < sentence.length; i += maxChars) {
      const slice = sentence.slice(i, i + maxChars)
      if (current && current.length + 1 + slice.length > maxChars) {
        parts.push(current)
        current = ''
      }
      current = current ? `${current} ${slice}` : slice
    }
  }
  if (current) parts.push(current)
  return parts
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
