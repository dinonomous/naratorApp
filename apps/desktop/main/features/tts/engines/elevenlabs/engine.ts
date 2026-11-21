import { remoteCall } from '~/shared/remote'
import { decodeSpeech } from '../audio'
import { speakInChunks } from '../chunked'
import type { SpeechEngine } from '../types'
import { pieceContext, stitchFields } from '../../continuity'
import { lineStability } from './spec'

/**
 * ElevenLabs' text to speech (`POST /v1/text-to-speech/{voice_id}`) through the remote transport, which brings
 * the key, timeout, retry, shared 429 cooldown and the ledger row. Plan 35.
 *
 * Speed is ours, as with OpenRouter: the API takes 0.7-1.2 and the profile goes 0.5-2, so `speed: 1` is sent and
 * decodeSpeech applies the line's speed with ffmpeg. MP3 rather than raw PCM for the same reason as there: the
 * file states its own rate. Emotion reaches this voice twice: as pace and pauses, and as a lower stability
 * (lineStability), which makes the voice itself more expressive.
 *
 * Continuity: every panel is its own request, so each is sent what surrounds it (continuity.ts). The neighbours'
 * request ids first (request stitching: the voice hears the audio it joins), their text when no usable id exists.
 * Each response's `request-id` is returned and stored with the panel's audio, which is what the next panel, or a
 * later re-voice of this one, stitches to.
 */

/** Below every model's request limit (v3's is 5,000); a panel is far shorter, a whole Short script may not be. */
const MAX_CHARS = 2500

/** "Request stitching is not available for the eleven_v3 model": v3 lines get their neighbours' text only. */
const takesIds = (model: string) => !model.startsWith('eleven_v3')

let loggedBilling = false
let warnedNoId = false

export const elevenlabsEngine: SpeechEngine = {
  id: 'elevenlabs',
  // One line at a time, in reading order: a panel can only stitch to the one before it once that one is done.
  // Two at once (the free plan's limit) would leave almost every panel's predecessor still in flight.
  maxConcurrent: 1,
  continuity: true,
  billed: true,
  async synthesize({ text, speed, tension, language, profile, context }, signal) {
    // Model and voice are set: synthesizeWaveform refuses a profile with a problem before any engine runs.
    const settings = profile.elevenlabs
    const requestIds: (string | null)[] = []
    const audio = await speakInChunks(
      text,
      language,
      MAX_CHARS,
      async (piece, index, pieces) => {
        const around = stitchFields(pieceContext(context, index, pieces, requestIds), takesIds(settings.model))
        const spoken = await remoteCall({
          provider: 'elevenlabs',
          path: `/v1/text-to-speech/${encodeURIComponent(settings.voiceId)}?output_format=mp3_44100_128`,
          body: {
            text: piece,
            model_id: settings.model,
            voice_settings: {
              stability: lineStability(settings, tension),
              similarity_boost: settings.similarity,
              style: settings.style,
              use_speaker_boost: true,
              speed: 1,
            },
            ...around,
          },
          signal,
          parse: async (response) => ({
            bytes: await response.arrayBuffer(),
            requestId: response.headers.get('request-id'),
            billed: Number(response.headers.get('character-cost')) || null,
          }),
          // Billed in credits per character; no USD comes back, so the row carries model and latency only.
          usage: {
            label: 'tts:speech',
            model: settings.model,
            prompt: [{ role: 'input', content: piece }],
            describe: ({ bytes, billed }) => `[${bytes.byteLength} bytes of mp3${billed ? `, ${billed} characters billed` : ''}]`,
          },
        })
        requestIds.push(spoken.requestId)
        if (!spoken.requestId && !warnedNoId) {
          // Without it nothing is stored and every panel quietly falls back to text context.
          warnedNoId = true
          console.warn('[tts] ElevenLabs answered without a request-id header: panels will stitch by text only')
        }
        const contextChars = (around.previous_text?.length ?? 0) + (around.next_text?.length ?? 0)
        if (!loggedBilling && contextChars && spoken.billed) {
          // The docs don't say whether context text is billed; this one line in main.log does.
          loggedBilling = true
          console.info(
            `[tts] ElevenLabs billed ${spoken.billed} characters for a ${piece.length}-character line sent with ${contextChars} characters of context`,
          )
        }
        return decodeSpeech(spoken.bytes, 'mp3', speed, signal)
      },
      signal,
    )
    // Ids only when every piece has one: a gap would let a neighbour stitch to audio it isn't next to.
    return requestIds.every((id): id is string => !!id) ? { ...audio, requestIds } : audio
  },
}
