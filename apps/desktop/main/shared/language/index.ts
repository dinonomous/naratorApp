import { en } from './en'
import type { LanguageSpec } from './types'

export type { LanguageSpec } from './types'

export const DEFAULT_LANGUAGE = 'en'

export const LANGUAGES: Readonly<Record<string, LanguageSpec>> = { en }

export function getLanguage(code: string): LanguageSpec {
  const spec = LANGUAGES[code]
  if (!spec) throw new Error(`Unknown language "${code}"`)
  return spec
}
