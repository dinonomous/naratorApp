/**
 * A range intro's script: what the beats are and the one function that decides which are allowed.
 * Pure and import-free so tools/checks/introScript.check.ts runs it, and the renderer can value-import
 * the types and the length estimate. Plan 22.
 *
 * A beat is ONE spoken line over ONE panel. The play order is fixed here, never trusted from the model
 * or the editor: the hook scene, the ask, the rewind line (names the hook's question and turns back), then the
 * "previously" recap. Whichever comes last leads straight into chapter one's first narration line.
 */
import { EMOTIONS } from '../narration/pacing/config'
import { estimateSpeechSeconds } from './clipPlan'
import type { VideoEffect } from './effects'
import { INTRO } from './intro.config'

export const INTRO_PARTS = ['hook', 'ask', 'pivot', 'recap'] as const
export type IntroPart = (typeof INTRO_PARTS)[number]
export type IntroStyle = 'hook' | 'hook_recap'
export type IntroAsk = 'none' | 'subscribe' | 'comment'
type Emotion = (typeof EMOTIONS)[number]

export interface IntroBeat {
  part: IntroPart
  panelId: number
  text: string
  emotion: Emotion
  /** 0..1, the same scale narration's pacing reads. */
  intensity: number
}

export interface IntroScript {
  version: 1
  beats: IntroBeat[]
}

/** Which panels each part may show. Hook, ask and rewind: the range's own chapters. Recap: the chapters before it. */
export interface AllowedPanels {
  hook: ReadonlySet<number>
  recap: ReadonlySet<number>
}

const DEFAULT_EMOTION: Record<IntroPart, Emotion> = { hook: 'tension', ask: 'hype', pivot: 'neutral', recap: 'neutral' }

/** Spoken text as TTS should get it: no markdown, no em dashes, one line. */
export function cleanLine(text: string): string {
  return text
    .replace(/[*_`#]/g, '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length

/** A beat's on-screen length before it is voiced: the spoken estimate plus the pad before the cut. */
function beatSeconds(text: string): number {
  return estimateSpeechSeconds(text) + INTRO.beatPadSeconds
}

export function introSeconds(beats: Pick<IntroBeat, 'text'>[]): number {
  return beats.reduce((sum, b) => sum + beatSeconds(b.text), 0)
}

/**
 * The motion each beat gets: the chapter clips' own Ken Burns, so the intro plays like the story it is cut
 * from. Only the very first panel pushes in (never a static open) and the rewind line pulls back.
 */
export function introEffect(part: IntroPart, indexInPart: number): VideoEffect {
  if (part === 'hook' && indexInPart === 0) return 'push-in'
  if (part === 'pivot') return 'pull-back'
  return 'auto'
}

export interface NormalizeOptions {
  style: IntroStyle
  ask: IntroAsk
}

/**
 * Brings beats from the model or the editor to a script that can be rendered. Returns what it kept and,
 * separately, every reason it dropped something: the generator logs those, the editor's save refuses on
 * them (a person's line must never vanish silently).
 */
export function normalizeScript(
  input: readonly Partial<IntroBeat>[],
  allowed: AllowedPanels,
  opts: NormalizeOptions,
): { beats: IntroBeat[]; problems: string[] } {
  const problems: string[] = []
  const seen = new Set<number>()
  const byPart: Record<IntroPart, IntroBeat[]> = { hook: [], ask: [], pivot: [], recap: [] }

  for (const raw of input) {
    const part = raw.part
    if (!part || !INTRO_PARTS.includes(part)) continue
    if (part === 'recap' && opts.style !== 'hook_recap') continue
    if (part === 'ask' && opts.ask === 'none') continue

    const text = cleanLine(raw.text ?? '')
    if (!text) continue
    const pool = part === 'recap' ? allowed.recap : allowed.hook
    const panelId = Number(raw.panelId)
    if (!pool.has(panelId)) {
      problems.push(`"${text}" points at a panel that is not ${part === 'recap' ? 'before this range' : 'in this range'}`)
      continue
    }
    if (seen.has(panelId)) {
      problems.push(`"${text}" repeats a panel another line already uses`)
      continue
    }
    if (wordCount(text) > INTRO.maxWords[part]) {
      problems.push(`"${text}" is over ${INTRO.maxWords[part]} words`)
      continue
    }
    if (byPart[part].length >= INTRO.beats[part].max) {
      problems.push(`more than ${INTRO.beats[part].max} ${part} lines; "${text}" was left out`)
      continue
    }
    seen.add(panelId)
    const emotion = EMOTIONS.includes(raw.emotion as Emotion) ? (raw.emotion as Emotion) : DEFAULT_EMOTION[part]
    const intensity = Number.isFinite(raw.intensity) ? Math.min(1, Math.max(0, raw.intensity!)) : 0.6
    byPart[part].push({ part, panelId, text, emotion, intensity })
  }

  // Past the length cap, lines go in this order: the recap's middle, the ask, the scene's tail down to its
  // minimum, and only then the recap's LAST line, which is the hand-off into chapter one. Never the rewind
  // line: an intro that stops before it leaves the viewer hanging.
  const recap = byPart.recap
  const hookTail = [...byPart.hook.slice(INTRO.beats.hook.min)].reverse()
  const dropOrder = [...recap.slice(0, -1).reverse(), ...byPart.ask, ...hookTail, ...recap.slice(-1)]
  const dropped = new Set<IntroBeat>()
  let seconds = introSeconds(INTRO_PARTS.flatMap((part) => byPart[part]))
  for (const beat of dropOrder) {
    if (seconds <= INTRO.maxSeconds) break
    dropped.add(beat)
    seconds -= beatSeconds(beat.text)
    problems.push(`over ${INTRO.maxSeconds} s; "${beat.text}" was left out`)
  }
  const beats = INTRO_PARTS.flatMap((part) => byPart[part].filter((b) => !dropped.has(b)))

  if (byPart.hook.length < INTRO.beats.hook.min) problems.push(`needs at least ${INTRO.beats.hook.min} hook lines`)
  if (byPart.pivot.length === 0) problems.push('needs the rewind line that hands into the story')
  return { beats, problems }
}

/** The stored column, read defensively: a hand-edited or older row yields an empty script, never a throw. */
export function parseIntroScript(json: string | null | undefined): IntroScript {
  if (!json) return { version: 1, beats: [] }
  try {
    const parsed = JSON.parse(json) as Partial<IntroScript>
    return { version: 1, beats: Array.isArray(parsed.beats) ? parsed.beats : [] }
  } catch (err) {
    console.warn('[intro] stored intro script is not valid JSON, treating it as empty:', err)
    return { version: 1, beats: [] }
  }
}

/** Whether a script is a complete intro: enough of a hook, and the rewind line that hands into the story. */
export function isCompleteIntro(beats: readonly IntroBeat[]): boolean {
  return beats.filter((b) => b.part === 'hook').length >= INTRO.beats.hook.min && beats.some((b) => b.part === 'pivot')
}
