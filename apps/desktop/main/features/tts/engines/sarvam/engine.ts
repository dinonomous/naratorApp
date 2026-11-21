import { config } from '~/core/config'
import { decodeWavPCM16 } from '~/shared/media/wav'
import { remoteCall } from '~/shared/remote'
import { speakInChunks } from '../chunked'
import { SAMPLE_RATE, type SpeechEngine } from '../types'

/**
 * Bulbul v3 over Sarvam's REST TTS, through the remote transport (timeout, retry, shared 429 cooldown and a
 * ledger row all come from there). Not offered in the voice editor yet (plan 19, decision 4): it is chosen
 * by `TTS_PROVIDER=sarvam`, with speaker and model from env. Bulbul has no voice blending, so the profile's
 * pull settings do nothing here; speed and pauses still apply.
 *
 * Not the `sarvamai` SDK: this is one POST with a base64 body in the reply.
 */

/** Bulbul's per-request text limit; longer lines are split and the audio joined. */
const MAX_CHARS = 2500

/** Bulbul's `language_code` for each language code we speak with it. */
const LANGUAGE_CODES: Record<string, string> = { en: 'en-IN' }

function requestSpeech(text: string, language: string, pace: number, signal?: AbortSignal): Promise<Buffer> {
  return remoteCall({
    provider: 'sarvam',
    path: '/text-to-speech',
    body: {
      text,
      model: config.sarvamTtsModel,
      speaker: config.sarvamTtsSpeaker,
      language_code: LANGUAGE_CODES[language],
      pace,
      speech_sample_rate: SAMPLE_RATE,
      // Lowercase. The docs list these as "WAV, MP3, Linear16, …" but the API
      // validator rejects anything but lowercase with a 400. Verified against
      // the live endpoint, 2026-09-26.
      output_audio_codec: 'wav',
    },
    signal,
    parse: async (response) => {
      const encoded = ((await response.json()) as { audios?: string[] }).audios?.[0]
      if (!encoded) throw new Error('Sarvam TTS returned no audio')
      return Buffer.from(encoded, 'base64')
    },
    // Bulbul bills per character and reports no cost, so the row carries model and latency only.
    usage: { label: 'tts:speech', model: config.sarvamTtsModel },
  })
}

export const sarvamEngine: SpeechEngine = {
  id: 'sarvam',
  billed: true,
  synthesize: ({ text, speed, language }, signal) =>
    speakInChunks(
      text,
      language,
      MAX_CHARS,
      async (piece) => decodeWavPCM16(await requestSpeech(piece, language.code, speed, signal)),
      signal,
    ),
}
