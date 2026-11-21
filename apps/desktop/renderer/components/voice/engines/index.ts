import type { ProfileEngine } from '~/features/tts/engines/specs'
import { elevenlabsUi } from './elevenlabs'
import { kokoroUi } from './kokoro'
import { openrouterUi } from './openrouter'
import type { EngineUi } from './types'

/** Each engine's part of the voice editor (plan 35); `satisfies` makes a missing engine a compile error. */
const ENGINE_UI = { kokoro: kokoroUi, openrouter: openrouterUi, elevenlabs: elevenlabsUi } satisfies { [K in ProfileEngine]: EngineUi<K> }

/** One engine's editor part with its settings type erased, for the editor that switches between them. */
export function engineUi(engine: ProfileEngine): EngineUi<ProfileEngine> {
  return ENGINE_UI[engine] as unknown as EngineUi<ProfileEngine>
}
