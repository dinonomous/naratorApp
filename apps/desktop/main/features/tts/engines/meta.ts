/**
 * What each speech engine is, as data. Import-free: the voice editor renders its sections from these
 * capabilities (never from an engine's id), and tools/checks reads them bare. Plan 20.
 */

export const ENGINE_IDS = ['kokoro', 'openrouter', 'sarvam'] as const
export type EngineId = (typeof ENGINE_IDS)[number]

export interface EngineInfo {
  name: string
  /** Where it runs and what it costs, in a few words. */
  note: string
  /** Mixes two voices by emotion (each emotion row's lean). */
  blend: boolean
  /** Language codes (shared/language) this engine can voice; profileProblem refuses a line outside them. */
  languages: readonly string[]
}

export const ENGINE_META = {
  kokoro: { name: 'Kokoro', note: 'On this computer · free', blend: true, languages: ['en'] },
  openrouter: { name: 'OpenRouter', note: 'Online · billed per line', blend: false, languages: ['en'] },
  sarvam: { name: 'Sarvam Bulbul', note: 'Online · billed per character', blend: false, languages: ['en'] },
} as const satisfies Record<EngineId, EngineInfo>
