import { getAlignPool, runAlignmentInference } from '~/ml/workerPool'
import type { AlignInput } from '~/ml/workers/align.worker'
import { SUBTITLES } from '../subtitles.config'
import { ctcAlign } from './ctc'
import { encodeWords, parseVocab, splitWords, wordTimings } from './tokenize'
import vocabTxt from './vocab.json'
import type { SpeechAligner } from './types'

const FRAME_SEC = 0.08 // 10 ms mel hop x 8 subsampling
const vocab = parseVocab(vocabTxt)

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/**
 * English forced aligner: NVIDIA parakeet-tdt_ctc-110m (CTC head, int8) in a worker, then CTC Viterbi against the text.
 * `text` must be what the voice spoke: ttsSynth's transformProsody(expandTitlesForSpeech(cleanNarrationText(narration))).
 */
export const parakeetAligner: SpeechAligner = {
  id: 'parakeet-ctc-110m-en',
  async align(audio, text, _language, signal) {
    signal?.throwIfAborted()
    const words = splitWords(text)
    if (words.length === 0) return { ok: true, words: [] }
    if (audio.samples.length < SUBTITLES.minAudioSec * audio.sampleRate) return { ok: false, reason: 'failed', message: 'audio too short' }

    // Resolving the model (inside getAlignPool) throws when it isn't downloaded, the user is signed out, or the
    // server doesn't list it: all "unavailable". A failure while running is "failed", except a missing dev file.
    let pool: ReturnType<typeof getAlignPool>
    try {
      pool = getAlignPool()
    } catch (err) {
      return { ok: false, reason: 'unavailable', message: message(err) }
    }
    let logProbs: Float32Array
    try {
      const input: AlignInput = { samples: audio.samples, sampleRate: audio.sampleRate }
      logProbs = await runAlignmentInference<Float32Array>(pool, input, signal)
    } catch (err) {
      signal?.throwIfAborted()
      const m = message(err)
      return { ok: false, reason: /no such file|ENOENT|doesn't exist/i.test(m) ? 'unavailable' : 'failed', message: m }
    }

    const V = vocab.blank + 1
    const T = logProbs.length / V
    const enc = encodeWords(vocab, words)
    const spans = ctcAlign(logProbs, T, V, enc.ids, vocab.blank, FRAME_SEC)
    if (!spans) return { ok: false, reason: 'failed', message: 'audio too short for the text' }
    const shift = SUBTITLES.startOffsetSec
    return {
      ok: true,
      words: wordTimings(vocab, words, enc.word, enc.ids, spans).map((w) => ({
        ...w,
        start: Math.max(0, Math.min(w.end, w.start - shift)),
      })),
    }
  },
}
