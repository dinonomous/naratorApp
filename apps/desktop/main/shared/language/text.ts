import type { LanguageSpec } from './types'

// The ONE place text is cut into sentences and clauses. Every function takes the language's data.

const cls = (chars: string) => `[${chars.replace(/[\\\]^-]/g, '\\$&')}]`

/** Where narration may be cut: after a sentence end or clause punctuation, or just before a joining word. */
export function segmentBoundary(lang: LanguageSpec): RegExp {
  const after = cls(lang.sentenceEnd + lang.clauseBreak.punctuation)
  return new RegExp(`(?<=${after})\\s+|\\s+(?=(?:${lang.clauseBreak.before.join('|')})\\b)`, 'gi')
}

export function splitSentences(text: string, lang: LanguageSpec): string[] {
  return text.split(new RegExp(`(?<=${cls(lang.sentenceEnd)})\\s+`))
}

/** The first sentence of `text` with its end mark, or null when it has no complete sentence. */
export function firstSentence(text: string, lang: LanguageSpec): string | null {
  return text.match(new RegExp(`^.+?${cls(lang.sentenceEnd)}(?=\\s|$)`, 's'))?.[0] ?? null
}

export function endsSentence(text: string, lang: LanguageSpec): boolean {
  return new RegExp(`${cls(lang.sentenceEnd)}$`).test(text)
}

/** Sentences as TTS chunking sees them: one may also end on the language's `chunkEnd`. */
export function splitForSpeech(text: string, lang: LanguageSpec): string[] {
  return text.split(new RegExp(`(?<=${cls(lang.sentenceEnd + lang.chunkEnd)})\\s+`))
}

/** Replaces each written form in `lang.speechExpansions` with its spoken form. */
export function expandForSpeech(text: string, lang: LanguageSpec): string {
  const keys = Object.keys(lang.speechExpansions)
  if (keys.length === 0) return text
  const re = new RegExp(`\\b(${keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g')
  return text.replace(re, (m) => lang.speechExpansions[m])
}
