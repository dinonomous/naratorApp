import { config } from '~/core/config'
import { decodeWavPCM16 } from '~/shared/media/wav'
import { getApiKey } from '~/shared/settings'
import { splitForTts } from './ttsText'

/**
 * Bulbul v3 over Sarvam's REST TTS endpoint — the remote alternative to the
 * local Kokoro pool, selected by `config.ttsProvider`.
 *
 * Deliberately `fetch` and not the `sarvamai` npm SDK: this is one POST with a
 * base64 body in the reply, and the SDK would be a dependency carried for that.
 * Deliberately not a piscina worker either — there is no model to keep warm, so
 * a pool would own nothing; concurrency is capped by the caller (ttsStage's
 * bounded loop), which is what `maxThreads` used to do for Kokoro.
 *
 * Returns the same `{ samples, sampleRate }` shape Kokoro does, so everything
 * downstream — the WAV encoder, `durationSeconds`, clip timing, the audio mix —
 * is untouched by the swap.
 */

const ENDPOINT = 'https://api.sarvam.ai/text-to-speech'

/** Hard API limit per request. Longer text is split, then concatenated. */
const MAX_CHARS = 2500

/** Matches Kokoro's output rate, so no resampling exists anywhere in the app. */
const SAMPLE_RATE = 24000

async function requestSpeech(apiKey: string, text: string, pace: number, signal?: AbortSignal): Promise<Buffer> {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'api-subscription-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      text,
      model: config.sarvamTtsModel,
      speaker: config.sarvamTtsSpeaker,
      language_code: config.sarvamTtsLanguage,
      pace: Math.min(2, Math.max(0.5, pace)),
      speech_sample_rate: SAMPLE_RATE,
      // Lowercase. The docs list these as "WAV, MP3, Linear16, …" but the API
      // validator rejects anything but lowercase with a 400. Verified against
      // the live endpoint, 2026-09-26.
      output_audio_codec: 'wav',
    }),
    signal,
  })

  if (!response.ok) {
    // The body carries the reason — unknown speaker, quota, oversized text —
    // and is the only thing that tells those apart from the status alone.
    throw new Error(`Sarvam TTS ${response.status}: ${(await response.text()).slice(0, 300)}`)
  }

  const body = (await response.json()) as { audios?: string[] }
  const encoded = body.audios?.[0]
  if (!encoded) throw new Error('Sarvam TTS returned no audio')
  return Buffer.from(encoded, 'base64')
}

/** Synthesizes `text` with Bulbul, concatenating the pieces when it had to split. */
export async function sarvamSynthesize(
  text: string,
  speed: number,
  signal?: AbortSignal,
): Promise<{ samples: Float32Array; sampleRate: number }> {
  // Same key as Sarvam's chat models — Settings → Providers. Throws naming it when unset.
  const apiKey = getApiKey('sarvam')

  const chunks = splitForTts(text, MAX_CHARS)
  if (chunks.length === 0) return { samples: new Float32Array(1), sampleRate: SAMPLE_RATE }

  const decoded: { samples: Float32Array; sampleRate: number }[] = []
  for (const chunk of chunks) {
    if (signal?.aborted) throw new Error('cancelled')
    decoded.push(decodeWavPCM16(await requestSpeech(apiKey, chunk, speed, signal)))
  }
  if (decoded.length === 1) return decoded[0]

  const total = decoded.reduce((n, d) => n + d.samples.length, 0)
  const samples = new Float32Array(total)
  let at = 0
  for (const d of decoded) {
    samples.set(d.samples, at)
    at += d.samples.length
  }
  return { samples, sampleRate: decoded[0].sampleRate }
}
