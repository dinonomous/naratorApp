import type { LanguageSpec } from '../../../shared/language/types'

/** One spoken word, in seconds from the start of the audio. */
export interface WordTiming {
  word: string
  start: number
  end: number
  /** Mean CTC log-probability of the word's tokens (closer to 0 = surer). -Infinity = no token in the vocab, so no time. */
  score: number
}

/** An aligner only throws for Stop: "unavailable" = the model is not here (yet), "failed" = it ran and could not. */
export type AlignResult = { ok: true; words: WordTiming[] } | { ok: false; reason: 'unavailable' | 'failed'; message: string }

/** Word times for audio whose text is known. `text` is what the voice SPOKE (see parakeet.ts), not what was written. */
export interface SpeechAligner {
  id: string
  align(
    audio: { samples: Float32Array; sampleRate: number },
    text: string,
    language: LanguageSpec,
    signal?: AbortSignal,
  ): Promise<AlignResult>
}
