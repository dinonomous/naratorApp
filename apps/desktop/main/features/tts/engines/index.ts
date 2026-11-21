import { config } from '~/core/config'
import type { VoiceProfile } from '../voiceProfile'
import { elevenlabsEngine } from './elevenlabs/engine'
import { kokoroEngine } from './kokoro/engine'
import { openrouterEngine } from './openrouter/engine'
import { sarvamEngine } from './sarvam/engine'
import type { EngineId } from './specs'
import type { SpeechEngine } from './types'

/**
 * The speech engines, by id: the runtime half (specs.ts is the settings half). `satisfies` makes a missing
 * entry a compile error. Plans 20 and 35.
 */
const ENGINES = {
  kokoro: kokoroEngine,
  openrouter: openrouterEngine,
  elevenlabs: elevenlabsEngine,
  sarvam: sarvamEngine,
} satisfies Record<EngineId, SpeechEngine>

/** The engine that speaks for this profile. `TTS_PROVIDER=sarvam` (a developer setting) overrides the profile's choice. */
export function engineFor(profile: VoiceProfile): SpeechEngine {
  return config.ttsProvider === 'sarvam' ? ENGINES.sarvam : ENGINES[profile.engine]
}

export { listSpeechModels, type SpeechModel } from './openrouter/catalog'
export { listElevenLabsCatalog, type ElevenLabsCatalog } from './elevenlabs/catalog'
export { SAMPLE_RATE, SPEED_RANGE, VoiceSetupError, type Waveform } from './types'
