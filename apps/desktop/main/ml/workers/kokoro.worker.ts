import { controlledSession, unpackTask, checkWorkerCancelled, taskTuning, type WorkerTask, type WorkerControl } from '../workerTask'
import { workerData } from 'piscina'
import { Tensor } from 'onnxruntime-node'
import { ManagedSession, type SessionTuning } from '../session'
import type { ModelSource } from '../modelSource'
import { phonemize as rawPhonemize } from 'phonemizer'
import { readNpz, type NpyArray } from '../npz'
import vocab from '../kokoroVocab.json'

/**
 * Piscina worker for Kokoro TTS — see main/ml/workers/yolo.worker.ts for why
 * the model path arrives via `workerData` instead of being resolved here.
 *
 * The phonemize/tokenize/blend/inference path was validated against a
 * reference implementation: identical phoneme string, identical token count,
 * identical raw sample count, 0.998 waveform correlation. Leave it alone.
 *
 * Two post-processing steps sit on top of it:
 *  - `trimSilence`: amplitude-threshold trim of leading/trailing near-silence,
 *    applied to the already-validated waveform. It does not touch inference.
 *  - Long-text splitting: when phonemization exceeds `MAX_PHONEME_LENGTH`,
 *    split the source text on sentence boundaries, synthesize each
 *    separately, and concatenate with a short silence gap. This is a safety
 *    fallback, not the common path — every personality prompt caps narration
 *    lines well under this limit (see `main/features/narration/prompts/personality/*`), so real
 *    manga narration should essentially never hit it.
 */

// Kokoro is always plain (never encrypted — see the plan's model registry), so
// this stays path-based: no decrypt, just the {model, voices} shape the other
// two workers now share.
const {
  model,
  voices: voicesSource,
  tuning,
} = workerData as {
  model: ModelSource
  voices: ModelSource
  tuning: SessionTuning
}

const MAX_PHONEME_LENGTH = 510
const SAMPLE_RATE = 24000
const VOCAB = vocab as Record<string, number>
const VOCAB_CHARS = new Set(Object.keys(VOCAB))

const SILENCE_AMPLITUDE_THRESHOLD = 0.001
const SILENCE_EDGE_PAD_SAMPLES = Math.round(0.02 * SAMPLE_RATE) // 20ms — don't clip onset/offset
/**
 * The pause between long-text split segments (one per sentence). Each segment is trimmed of Kokoro's own lead and
 * tail silence first, so this IS the pause: untrimmed, a boundary measured ~0.85-0.9 s (lead + tail + gap), which in
 * a short reads as a stall at every cut. ~0.25 s + the 20 ms pads is a natural sentence break.
 */
const CHUNK_GAP_SAMPLES = Math.round(0.25 * SAMPLE_RATE)

let sessionPromise: Promise<ManagedSession> | undefined
function getSession(control?: WorkerControl): Promise<ManagedSession> {
  if (!sessionPromise) sessionPromise = ManagedSession.open(() => Promise.resolve(model.path), 'kokoro', taskTuning(tuning, control))
  return sessionPromise
}

let voicesPromise: Promise<Map<string, NpyArray>> | undefined
function getVoices(): Promise<Map<string, NpyArray>> {
  if (!voicesPromise) voicesPromise = readNpz(voicesSource.path)
  return voicesPromise
}

/**
 * The npm `phonemizer` package strips punctuation and splits by clause, but
 * Kokoro's vocab assigns real tokens to punctuation (pause/prosody cues), so
 * it has to survive. Split on punctuation runs, phonemize only the spans
 * between, and reinsert the punctuation verbatim. Deliberately NOT kokoro-js's
 * own wrapper, which applies extra IPA remapping Kokoro does not expect.
 */
/**
 * Note the apostrophes are NOT in this class, deliberately.
 *
 * With `'` in it, "the boy's head" split into "the boy" + "'" + "s head", and
 * phonemizing that orphaned "s" as its own word gives `ˈɛs` — the letter S,
 * read aloud as "ess". Every possessive and contraction in the script came out
 * as "boy ESS head" / "he ESS here". `'` isn't in kokoro's vocab either (unlike
 * `—` and `…`, which are real tokens), so it was being dropped straight after
 * the split anyway — treating it as punctuation bought nothing and broke the
 * word. Left inside the span, espeak handles it natively: `bˈɔɪz`.
 */
const PUNCT_RUN = /(\s*[;:,.!?¡¿—…"“”()[\]{}]+\s*)+/g

async function phonemizeKeepingPunctuation(text: string, lang = 'en-us'): Promise<string> {
  const parts: { punct: boolean; text: string }[] = []
  let last = 0
  for (const m of text.matchAll(PUNCT_RUN)) {
    if (m.index! > last) parts.push({ punct: false, text: text.slice(last, m.index) })
    if (m[0].length > 0) parts.push({ punct: true, text: m[0] })
    last = m.index! + m[0].length
  }
  if (last < text.length) parts.push({ punct: false, text: text.slice(last) })

  const phonemized = await Promise.all(parts.map(async (p) => (p.punct ? p.text : (await rawPhonemize(p.text, lang)).join(' '))))
  return [...phonemized.join('')]
    .filter((c) => VOCAB_CHARS.has(c))
    .join('')
    .trim()
}

function tokenize(phonemes: string): number[] {
  if (phonemes.length > MAX_PHONEME_LENGTH) {
    throw new Error(`text too long: ${phonemes.length} phonemes > ${MAX_PHONEME_LENGTH}`)
  }
  const ids: number[] = []
  for (const ch of phonemes) {
    const id = VOCAB[ch]
    if (id !== undefined) ids.push(id)
  }
  return ids
}

/** Trims near-silent samples from both ends, keeping a small pad so onset/offset isn't clipped. */
function trimSilence(samples: Float32Array): Float32Array {
  let start = 0
  let end = samples.length
  while (start < end && Math.abs(samples[start]) < SILENCE_AMPLITUDE_THRESHOLD) start++
  while (end > start && Math.abs(samples[end - 1]) < SILENCE_AMPLITUDE_THRESHOLD) end--
  if (start === 0 && end === samples.length) return samples
  const from = Math.max(0, start - SILENCE_EDGE_PAD_SAMPLES)
  const to = Math.min(samples.length, end + SILENCE_EDGE_PAD_SAMPLES)
  return samples.slice(from, to)
}

/** Splits on sentence boundaries — used only when a single call would exceed kokoro's phoneme context. */
function splitIntoSentences(text: string): string[] {
  const parts = text.match(/[^.!?]+[.!?]*\s*/g)
  return parts && parts.length > 0 ? parts.map((p) => p.trim()).filter(Boolean) : [text]
}

/** `(1-w)*v1 + w*v2, w = clamp(tension,0,1) ** power`. */
function blendedStyleSlice(v1: NpyArray, v2: NpyArray, tension: number, power: number, tokenCount: number): Float32Array {
  const t = Math.max(0, Math.min(1, tension))
  const w = Math.pow(t, power <= 0 ? 1.0 : power)
  const offset = tokenCount * 256
  const out = new Float32Array(256)
  for (let i = 0; i < 256; i++) {
    out[i] = (1 - w) * v1.data[offset + i] + w * v2.data[offset + i]
  }
  return out
}

export interface KokoroSynthInput {
  text: string
  baseVoice: string
  tensionVoice: string
  voiceTension: number
  blendPower: number
  speed: number
}

export interface KokoroSynthOutput {
  samples: Float32Array
  sampleRate: number
}

async function synthesizeSegment(
  session: ReturnType<typeof controlledSession>,
  v1: NpyArray,
  v2: NpyArray,
  phonemes: string,
  input: KokoroSynthInput,
): Promise<Float32Array | null> {
  let tokens: number[]
  try {
    tokens = tokenize(phonemes)
  } catch {
    // A single sentence somehow still exceeds the phoneme limit (near-impossible
    // given every personality prompt's word caps) — drop it rather than fail
    // the whole panel over a handful of words.
    return null
  }
  const style = blendedStyleSlice(v1, v2, input.voiceTension, input.blendPower, tokens.length)
  const inputIds = new BigInt64Array([0n, ...tokens.map(BigInt), 0n])
  const feeds = {
    tokens: new Tensor('int64', inputIds, [1, inputIds.length]),
    style: new Tensor('float32', style, [1, 256]),
    speed: new Tensor('float32', new Float32Array([input.speed]), [1]),
  }
  const results = await session.run(feeds)
  return Float32Array.from(results[session.outputNames[0]].data as Float32Array)
}

export default async function synthesize(task: KokoroSynthInput | WorkerTask<KokoroSynthInput>): Promise<KokoroSynthOutput> {
  const { input, control } = unpackTask(task)
  checkWorkerCancelled(control)
  const [nativeSession, voices] = await Promise.all([getSession(control), getVoices()])
  const session = controlledSession(nativeSession, control)
  const v1 = voices.get(input.baseVoice)
  const v2 = voices.get(input.tensionVoice)
  if (!v1 || !v2) throw new Error(`unknown voice: ${input.baseVoice} / ${input.tensionVoice}`)

  // British voices (bf_/bm_) were trained on British phonemes. In this phonemizer build `en` is British
  // ("təmˈɑːtəʊ") and `en-gb` silently falls back to American, so `en` it is.
  const lang = input.baseVoice.startsWith('b') ? 'en' : 'en-us'
  const fullPhonemes = await phonemizeKeepingPunctuation(input.text, lang)
  const phonemeSegments =
    fullPhonemes.length > MAX_PHONEME_LENGTH
      ? await Promise.all(splitIntoSentences(input.text).map((s) => phonemizeKeepingPunctuation(s, lang)))
      : [fullPhonemes]

  const waveforms: Float32Array[] = []
  for (const phonemes of phonemeSegments) {
    if (!phonemes) continue
    const waveform = await synthesizeSegment(session, v1, v2, phonemes, input)
    if (waveform) waveforms.push(trimSilence(waveform))
  }

  let combined: Float32Array
  if (waveforms.length <= 1) {
    combined = waveforms[0] ?? new Float32Array(1)
  } else {
    const gap = new Float32Array(CHUNK_GAP_SAMPLES)
    const total = waveforms.reduce((n, w) => n + w.length, 0) + gap.length * (waveforms.length - 1)
    combined = new Float32Array(total)
    let offset = 0
    waveforms.forEach((w, i) => {
      combined.set(w, offset)
      offset += w.length
      if (i < waveforms.length - 1) {
        combined.set(gap, offset)
        offset += gap.length
      }
    })
  }

  const trimmed = trimSilence(combined)
  return { samples: trimmed, sampleRate: SAMPLE_RATE }
}
