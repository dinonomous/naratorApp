import { CHANNEL_DNA_CORE, NARRATION_PERSON, getActivePersonBlock } from '../common'
import { ACTION_DNA } from './actionDna'
import { PROMPT as DESCENT_PROMPT } from './descent'
import { PROMPT as GHOST_PROMPT } from './ghost'
import { PROMPT as HERALD_PROMPT } from './herald'
import { DNA as RIOT_DNA, PROMPT as RIOT_PROMPT } from './riot'
import { DNA as WITNESS_DNA, PROMPT as WITNESS_PROMPT } from './witness'

/** Ported from `app/prompts/personality/__init__.py` — narrator personality modes. */

export const PERSONALITIES = new Set(['ghost', 'herald', 'witness', 'descent', 'riot'])
export const NARRATION_PERSONS = new Set(['third', 'first', 'interior_peaks'])

const DEFAULT_MODE = 'ghost'

const MODE_DEFAULT_PERSON: Record<string, string> = {
  ghost: 'third',
  herald: 'third',
  witness: 'interior_peaks',
  descent: 'third',
  riot: 'third',
}

const PROMPTS: Record<string, string> = {
  ghost: GHOST_PROMPT,
  herald: HERALD_PROMPT,
  witness: WITNESS_PROMPT,
  descent: DESCENT_PROMPT,
  riot: RIOT_PROMPT,
}

const MODE_DNA: Record<string, string> = {
  ghost: ACTION_DNA,
  herald: ACTION_DNA,
  witness: WITNESS_DNA,
  descent: ACTION_DNA,
  riot: RIOT_DNA,
}

export interface NarrationSampling {
  temperature: number
  topK: number
  topP: number
}

export const NARRATION_SAMPLING: Record<string, NarrationSampling> = {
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

export function validateNarrationPerson(
  person: string | null | undefined,
  mode?: string | null,
): string {
  const key = (person || '').trim().toLowerCase()
  if (NARRATION_PERSONS.has(key)) return key
  return MODE_DEFAULT_PERSON[validateMode(mode)] ?? 'third'
}

export function getPersonalityPrompt(mode: string | null | undefined): string {
  return PROMPTS[validateMode(mode)]
}

/** Personality voice + person rules + shared core + mode DNA. */
export function getNarrationSystem(
  mode: string | null | undefined,
  narrationPerson?: string | null,
): string {
  const key = validateMode(mode)
  const person = validateNarrationPerson(narrationPerson, key)
  const active = getActivePersonBlock(person)
  return `${PROMPTS[key]}\n\n${active}\n\n${NARRATION_PERSON}\n\n${CHANNEL_DNA_CORE}\n\n${MODE_DNA[key]}`
}

export function getNarrationSampling(mode: string | null | undefined): NarrationSampling {
  return { ...NARRATION_SAMPLING[validateMode(mode)] }
}
