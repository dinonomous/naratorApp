import { HOUSE_STYLE } from '../houseStyle'
import { ACTION_DNA } from './actionDna'
import { DNA as DESCENT_DNA, PROMPT as DESCENT_PROMPT } from './descent'
import { PROMPT as GHOST_PROMPT } from './ghost'
import { PROMPT as HERALD_PROMPT } from './herald'
import { DNA as RIOT_DNA, PROMPT as RIOT_PROMPT } from './riot'
import { CHECK as WITNESS_CHECK, PROMPT as WITNESS_PROMPT } from './witness'

/** Narrator personality modes: voice prompt + mode DNA + sampling, per mode. */

const PERSONALITIES = new Set(['ghost', 'herald', 'witness', 'descent', 'riot'])
const NARRATION_PERSONS = new Set(['third', 'first', 'interior_peaks'])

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
}

/** One style string per mode: its voice prompt, then its DNA. */
const STYLES: Record<string, string> = {
  ghost: `${GHOST_PROMPT}\n\n${ACTION_DNA}`,
  herald: `${HERALD_PROMPT}\n\n${ACTION_DNA}`,
  witness: WITNESS_PROMPT,
  descent: `${DESCENT_PROMPT}\n\n${DESCENT_DNA}`,
  riot: `${RIOT_PROMPT}\n\n${RIOT_DNA}`,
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

export function validateMode(mode: string | null | undefined): string {
  const key = (mode || '').trim().toLowerCase()
  return PERSONALITIES.has(key) ? key : DEFAULT_MODE
}

export function validateNarrationPerson(person: string | null | undefined, mode?: string | null): string {
  const key = (person || '').trim().toLowerCase()
  if (NARRATION_PERSONS.has(key)) return key
  return MODE_DEFAULT_PERSON[validateMode(mode)] ?? 'third'
}

/** What goes in the prompt's <style> block: the house style, then the mode's own voice. */
export function getNarrationStyle(mode: string | null | undefined): string {
  return `${HOUSE_STYLE}\n\n${STYLES[validateMode(mode)]}`
}

/** A mode's own read-back, placed with the other checks at the end of the prompt ('' when it has none). */
export function getNarrationStyleCheck(mode: string | null | undefined): string {
  return validateMode(mode) === 'witness' ? WITNESS_CHECK : ''
}

export function getNarrationSampling(mode: string | null | undefined): NarrationSampling {
  return { ...NARRATION_SAMPLING[validateMode(mode)] }
}
