import type { LanguageSpec } from '~/shared/language'
import { parakeetAligner } from './parakeet'
import type { SpeechAligner } from './types'

export type { AlignResult, SpeechAligner, WordTiming } from './types'

/** The aligner for a language, or null when none exists (English only for now). */
export function alignerFor(language: LanguageSpec): SpeechAligner | null {
  return language.code === 'en' ? parakeetAligner : null
}
