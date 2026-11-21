import { elevenlabsSpec } from './elevenlabs/spec'
import { kokoroSpec } from './kokoro/spec'
import { openrouterSpec } from './openrouter/spec'
import type { EngineSpec } from './types'

/**
 * The engines a voice profile can choose, each one's settings half (plan 35). Import-free: the voice editor
 * renders from these, the API and the TTS stage check profiles with them, tools/checks reads them bare.
 *
 * Adding an engine: a folder beside kokoro/ with `spec.ts` (settings) and `engine.ts` (synthesis), a line here,
 * a line in index.ts, and its section in renderer/components/voice/engines. Each table is checked against the
 * engine list by `satisfies`, so a missing piece is a compile error.
 */
export const ENGINE_SPECS = { kokoro: kokoroSpec, openrouter: openrouterSpec, elevenlabs: elevenlabsSpec }

export type ProfileEngine = keyof typeof ENGINE_SPECS
/** Each engine's block in the voice profile. */
export type EngineSettings = { [K in ProfileEngine]: (typeof ENGINE_SPECS)[K]['defaults'] }

/** In the order the editor offers them. */
export const PROFILE_ENGINES = Object.keys(ENGINE_SPECS) as ProfileEngine[]

/**
 * Sarvam is no profile choice: `TTS_PROVIDER=sarvam` (a developer setting) overrides the profile's engine, with
 * speaker and model from env (plan 19, decision 4). So it has an engine and no spec.
 */
export type EngineId = ProfileEngine | 'sarvam'

/** One engine's spec with its settings type erased: what code that loops over engines works with. */
export function specOf(engine: ProfileEngine): EngineSpec<unknown> {
  return ENGINE_SPECS[engine] as unknown as EngineSpec<unknown>
}
