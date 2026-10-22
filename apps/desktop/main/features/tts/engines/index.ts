import { config } from '~/core/config'
import type { VoiceProfile } from '../voiceProfile'
import { kokoroEngine } from './kokoro'
import type { EngineId } from './meta'
import { openrouterEngine } from './openrouter'
import { sarvamEngine } from './sarvam'
import type { SpeechEngine } from './types'

/**
 * The speech engines, by id. Adding one is a file beside these and a line here; `satisfies` makes a missing
 * entry (or a meta.ts id without an engine) a compile error. Plan 20.
 */
const ENGINES = { kokoro: kokoroEngine, openrouter: openrouterEngine, sarvam: sarvamEngine } satisfies Record<EngineId, SpeechEngine>

/** The engine that speaks for this profile. `TTS_PROVIDER=sarvam` (a developer setting) overrides the profile's choice. */
export function engineFor(profile: VoiceProfile): SpeechEngine {
  return config.ttsProvider === 'sarvam' ? ENGINES.sarvam : ENGINES[profile.engine]
}

export { listSpeechModels, type SpeechModel } from './openrouter'
export { SAMPLE_RATE, SPEED_RANGE, VoiceSetupError, type Waveform } from './types'
