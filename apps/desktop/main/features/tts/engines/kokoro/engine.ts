import { runKokoroInference } from '~/ml/workerPool'
import type { KokoroSynthOutput } from '~/ml/workers/kokoro.worker'
import type { SpeechEngine } from '../types'

/** Local Kokoro through its piscina pool: free, offline, and the only engine that mixes two voices by emotion. */
export const kokoroEngine: SpeechEngine = {
  id: 'kokoro',
  async synthesize({ text, speed, tension, profile }, signal) {
    const { baseVoice, emotionVoice, blendPower, mix } = profile.kokoro
    return runKokoroInference<KokoroSynthOutput>(
      {
        text,
        baseVoice,
        tensionVoice: mix ? emotionVoice : baseVoice,
        voiceTension: tension,
        blendPower,
        speed,
      },
      signal,
    )
  },
}
