import { remoteCall } from '~/shared/remote'
import { decodeSpeech } from '../audio'
import { speakInChunks } from '../chunked'
import type { SpeechEngine } from '../types'

/**
 * OpenRouter's speech endpoint (`POST /audio/speech`, OpenAI-compatible) through the remote transport.
 *
 * Kept deliberately plain, because speech models differ more than their shared API suggests: some ignore
 * `speed`, some ignore `instructions`, and raw `pcm` arrives at whatever rate the model uses. So only the
 * text, model and voice are sent; the answer is MP3 (it states its own rate) and the line's speed (overall
 * x emotion pacing) is applied on our side by decodeSpeech. Emotion therefore reaches an online voice as
 * pace and pauses, the same on every model.
 */

/** `/audio/speech` takes 4096 characters; longer lines are split and the audio joined. */
const MAX_CHARS = 4000

export const openrouterEngine: SpeechEngine = {
  id: 'openrouter',
  billed: true,
  async synthesize({ text, speed, language, profile }, signal) {
    // Both set: synthesizeWaveform refuses a profile with a problem (profileProblem) before any engine runs.
    const { model, voice } = profile.openrouter
    return speakInChunks(
      text,
      language,
      MAX_CHARS,
      async (piece) =>
        decodeSpeech(
          await remoteCall({
            provider: 'openrouter',
            path: '/audio/speech',
            body: { model, input: piece, voice, response_format: 'mp3' },
            signal,
            parse: (response) => response.arrayBuffer(),
            usage: {
              label: 'tts:speech',
              model,
              prompt: [{ role: 'input', content: piece }],
              describe: (bytes) => `[${bytes.byteLength} bytes of mp3]`,
            },
          }),
          'mp3',
          speed,
          signal,
        ),
      signal,
    )
  },
}
