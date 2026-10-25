/** Everything language-specific the app needs, as data. Code asks the registry; it never branches on a code. */
export interface LanguageSpec {
  /** ISO 639-1, the value stored in narration_results.language. */
  code: string
  /** Shown to people ("English"), including in refusals. */
  name: string
  /** Characters that end a sentence (the inside of a regex character class). */
  sentenceEnd: string
  /** Extra characters that end a TTS chunk, on top of `sentenceEnd` (English: the ellipsis). */
  chunkEnd: string
  clauseBreak: {
    /** Characters a clause may be cut after (inside a character class). */
    punctuation: string
    /** Words a clause may be cut before. */
    before: readonly string[]
  }
  /** Words a subtitle line must not end on (articles, prepositions). */
  noBreakAfter: readonly string[]
  subtitle: { lineChars: number; lines: number; maxSeconds: number; minSeconds: number }
  /** Written form -> spoken form, applied before TTS only ("Mr." -> "Mister"). */
  speechExpansions: Readonly<Record<string, string>>
}
