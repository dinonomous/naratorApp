import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ProfileEngine } from '~/features/tts/engines/specs'
import type { VoiceProfile } from '~/features/tts/voiceProfile'

export interface EngineSectionProps<K extends ProfileEngine> {
  /** The engine's own block of the draft profile. */
  value: VoiceProfile[K]
  onChange: (patch: Partial<VoiceProfile[K]>) => void
  /** The ▶ Listen button, which sits beside the voice picker. */
  listen: ReactNode
  /** Why the draft can't speak yet (profileProblem), shown at the field that fixes it. */
  problem: string | null
}

/** An engine's part of the voice editor. The editor draws the shared rows; these are the ones only this engine has. */
export interface EngineUi<K extends ProfileEngine> {
  icon: LucideIcon
  /** Picks the voice: always shown, under the engine choice. */
  Voice: (props: EngineSectionProps<K>) => ReactNode
  /** Its own rows inside Fine-tune; `label` is how Fine-tune's summary line names them. */
  tuning?: { label: string; Rows: (props: EngineSectionProps<K>) => ReactNode }
  /** The per-emotion column's header, when an emotion's lean reaches this voice (spec `leans`). */
  leanLabel?: string
}
