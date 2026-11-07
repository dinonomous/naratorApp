import { getKokoroPool } from '~/ml/workerPool'
import type { SpeechEngine } from './types'

/** Local Kokoro through its piscina pool: free, offline, and the only engine that mixes two voices by emotion. */
export const kokoroEngine: SpeechEngine = {
  id: 'kokoro',
  async synthesize({ text, speed, tension, profile }) {
    const { baseVoice, emotionVoice, blendPower, mix } = profile.kokoro
    const result = (await getKokoroPool().run({
      text,
      baseVoice,
      tensionVoice: mix ? emotionVoice : baseVoice,
      voiceTension: tension,
      blendPower,
      speed,
    })) as {
      samples: number[]
      sampleRate: number
    }
    return { samples: Float32Array.from(result.samples), sampleRate: result.sampleRate }
  },
}
