import { HOUSE_STYLE } from '../houseStyle'
import { CHECK as DESCENT_CHECK, PROMPT as DESCENT_PROMPT } from './descent'
import { CHECK as GHOST_CHECK, PROMPT as GHOST_PROMPT } from './ghost'
import { CHECK as HERALD_CHECK, PROMPT as HERALD_PROMPT } from './herald'
import { CHECK as RIOT_CHECK, PROMPT as RIOT_PROMPT } from './riot'
import { CHECK as WITNESS_CHECK, PROMPT as WITNESS_PROMPT } from './witness'

/** Narrator personality modes: voice prompt + read-back check + sampling, per mode. */

const PERSONALITIES = new Set(['ghost', 'herald', 'witness', 'descent', 'riot', 'custom'])
const NARRATION_PERSONS = new Set(['third', 'first', 'interior_peaks'])

/** The longest custom style accepted (characters); the router and the MCP tool enforce it. */
export const CUSTOM_STYLE_MAX = 6000

/** A creator's own narrator voice (series.narrator_style), used when the mode is 'custom'. */
export interface CustomStyle {
  text: string
  /** false: no house style under it, only the contract. */
  houseStyle: boolean
}

// A series nobody configured gets the storyteller that moves with the scene. Ghost ("never excited, never
// surprised") was the default, and it narrated a comedy of misunderstanding for 18 chapters with the jokes
// held at arm's length. renderer/components/series/narration/NarrationSettingsCard.tsx shows the same default.
const DEFAULT_MODE = 'witness'

const MODE_DEFAULT_PERSON: Record<string, string> = {
  ghost: 'third',
  herald: 'third',
  witness: 'interior_peaks',
  descent: 'third',
  riot: 'third',
  custom: 'third',
}

/** Each mode's voice (what follows the house style in <style>) and its read-back (placed at the end of the prompt). */
const STYLES: Record<string, { prompt: string; check: string }> = {
  ghost: { prompt: GHOST_PROMPT, check: GHOST_CHECK },
  herald: { prompt: HERALD_PROMPT, check: HERALD_CHECK },
  witness: { prompt: WITNESS_PROMPT, check: WITNESS_CHECK },
  descent: { prompt: DESCENT_PROMPT, check: DESCENT_CHECK },
  riot: { prompt: RIOT_PROMPT, check: RIOT_CHECK },
}

export interface NarrationSampling {
  temperature: number
  topK: number
  topP: number
}

const NARRATION_SAMPLING: Record<string, NarrationSampling> = {
  ghost: { temperature: 0.75, topK: 40, topP: 0.9 },
  herald: { temperature: 0.8, topK: 50, topP: 0.92 },
  witness: { temperature: 0.87, topK: 65, topP: 0.95 },
  descent: { temperature: 0.82, topK: 50, topP: 0.9 },
  // Highest of any mode on purpose: the joke is the least predictable next
  // token, and a timid sample here reads as a flat retelling with no punchline.
  riot: { temperature: 0.95, topK: 80, topP: 0.97 },
}
// A custom style samples like the default storyteller.
NARRATION_SAMPLING.custom = NARRATION_SAMPLING[DEFAULT_MODE]

export function validateMode(mode: string | null | undefined): string {
  const key = (mode || '').trim().toLowerCase()
  return PERSONALITIES.has(key) ? key : DEFAULT_MODE
}

export function validateNarrationPerson(person: string | null | undefined, mode?: string | null): string {
  const key = (person || '').trim().toLowerCase()
  if (NARRATION_PERSONS.has(key)) return key
  return MODE_DEFAULT_PERSON[validateMode(mode)] ?? 'third'
}

/**
 * The mode a series actually narrates with. 'custom' with no text falls back to the default mode, so an empty
 * textarea never sends an empty <style>.
 */
export function seriesNarrator(
  series: { narratorMode?: string | null; narratorStyle?: string | null; narratorHouseStyle?: boolean | null } | undefined,
): {
  mode: string
  customStyle?: CustomStyle
} {
  const mode = validateMode(series?.narratorMode)
  const text = (series?.narratorStyle ?? '').trim()
  if (mode !== 'custom') return { mode }
  if (!text) return { mode: DEFAULT_MODE }
  return { mode, customStyle: { text: text.slice(0, CUSTOM_STYLE_MAX), houseStyle: series?.narratorHouseStyle ?? true } }
}

/** A built-in mode's own voice, without the house style: what "start from" copies into a custom style. */
export function builtinVoice(mode: string): string {
  const key = validateMode(mode)
  return key === 'custom' ? '' : STYLES[key].prompt
}

/** What goes in the prompt's <style> block: the house style, then the mode's own voice (or the creator's). */
export function getNarrationStyle(mode: string | null | undefined, custom?: CustomStyle): string {
  const key = validateMode(mode)
  if (key === 'custom') {
    if (!custom?.text.trim()) return getNarrationStyle(DEFAULT_MODE)
    return custom.houseStyle ? `${HOUSE_STYLE}\n\n${custom.text.trim()}` : custom.text.trim()
  }
  return `${HOUSE_STYLE}\n\n${STYLES[key].prompt}`
}

/** A mode's own read-back, placed with the other checks at the end of the prompt ('' for a custom style). */
export function getNarrationStyleCheck(mode: string | null | undefined): string {
  return STYLES[validateMode(mode)]?.check ?? ''
}

export function getNarrationSampling(mode: string | null | undefined): NarrationSampling {
  return { ...NARRATION_SAMPLING[validateMode(mode)] }
}
