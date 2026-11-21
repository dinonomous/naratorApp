import type { LanguageSpec } from '../../../shared/language'
import { splitForTts } from '../ttsText'
import { SAMPLE_RATE, type Waveform } from './types'

/**
 * For engines with a per-request text limit: split on sentence boundaries, speak each piece, join the audio.
 * One place for it, so every online engine splits the same way.
 */
export async function speakInChunks(
  text: string,
  lang: LanguageSpec,
  maxChars: number,
  /** `pieces` is the whole split, so a stitching engine can pass a piece's neighbours as context. */
  speak: (piece: string, index: number, pieces: string[]) => Promise<Waveform>,
  signal?: AbortSignal,
): Promise<Waveform> {
  const parts: Waveform[] = []
  const pieces = splitForTts(text, maxChars, lang)
  for (const [index, piece] of pieces.entries()) {
    signal?.throwIfAborted()
    parts.push(await speak(piece, index, pieces))
  }
  const samples = new Float32Array(parts.reduce((n, p) => n + p.samples.length, 0))
  let at = 0
  for (const p of parts) {
    samples.set(p.samples, at)
    at += p.samples.length
  }
  return { samples, sampleRate: parts[0]?.sampleRate ?? SAMPLE_RATE }
}
