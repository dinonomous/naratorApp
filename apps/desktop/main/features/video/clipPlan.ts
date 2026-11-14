/**
 * Which panels become clips, in what order, for how long, and moving which way.
 *
 * Pure on purpose (its one import is kenBurnsGeometry, equally pure) — the same
 * two reasons as that module,
 * plus a third: the renderer value-imports this module (see
 * renderer/next.config.js `externalDir`) so the editor's program monitor lays
 * its timeline out with the render's own rules rather than a second copy of
 * them. Anything reaching sharp/electron/the DB must stay in video.ts.
 *
 * This decides ordering and timing only. Pixel geometry is kenBurnsGeometry.ts.
 */
import { resolveEffect, type VideoEffect } from './effects'

/** A panel with all four crop edges set can be cut into a clip; without them there is nothing to crop. */
export const hasBbox = (p: { bboxX1: number | null; bboxY1: number | null; bboxX2: number | null; bboxY2: number | null }): boolean =>
  p.bboxX1 !== null && p.bboxY1 !== null && p.bboxX2 !== null && p.bboxY2 !== null

/** Fade-in duration for a transition into `emotion` — how abrupt the cut feels. */
function getTransition(emotion: string): number {
  switch (emotion) {
    case 'hype':
      return 0.05
    case 'tension':
      return 0.12
    case 'sadness':
      return 0.22
    case 'warmth':
      return 0.25
    default:
      return 0.12
  }
}

/** Kokoro's measured speaking rate — see `narrationWordsPerPanel` in main/core/config.ts. */
const KOKORO_WPM = 164

export interface ClipInput {
  panelId: number
  panelIndex: number
  /** null/empty means the narration stage judged this panel a hold-frame — it is cut. */
  narration: string | null
  emotion: string | null
  /** From the panel's latest audio result. null when TTS hasn't run for it yet. */
  audioDurationSeconds: number | null
  appliedPause: number | null
  hasBbox: boolean
  /** The panel's raw `videoEffect` column — '' means 'auto'. */
  effect: string
}

export type SkipReason = 'no-narration' | 'no-bbox'

export interface PlannedClip {
  panelId: number
  panelIndex: number
  /** Position in the rendered video, seconds from the chapter's start. */
  start: number
  /** `pause + audio` — how long the panel is actually on screen. */
  duration: number
  /** Silence before the narration begins; the picture is already moving. */
  pause: number
  /** True when `duration` came from a word-count estimate, not a synthesized wav. */
  estimated: boolean
  emotion: string
  direction: 'left-right' | 'right-left'
  zoomDirection: 'in' | 'out'
  /** Fade-in from black at the head of the clip. 0 for the first one. */
  crossfadeDur: number
  effect: VideoEffect
}

export interface ExcludedPanel {
  panelId: number
  panelIndex: number
  reason: SkipReason
}

export interface ClipPlan {
  clips: PlannedClip[]
  excluded: ExcludedPanel[]
  totalDuration: number
}

/** The Ken Burns zoom table has no entry for `humor`; everything else maps 1:1. */
export function emotionForKenBurns(emotion: string | null | undefined): string {
  if (!emotion) return 'neutral'
  return emotion === 'humor' ? 'neutral' : emotion
}

/** Seconds a line takes to speak, for panels whose wav doesn't exist yet. */
export function estimateSpeechSeconds(narration: string): number {
  const words = narration.trim().split(/\s+/).filter(Boolean).length
  return words / (KOKORO_WPM / 60)
}

/**
 * Turns a chapter's panels into the clip sequence the video stage renders.
 *
 * The skip rules mirror `collectValidPanels` in video.ts: an empty narration is
 * a deliberate cut (the narration stage's PANEL SKIP rule — if it didn't earn a
 * line it doesn't earn screen time), and a panel with no bbox has nothing to
 * crop. Missing audio is NOT a skip here: the render re-synthesizes it via
 * `ensurePanelAudio`, so those panels do ship — their duration is just an
 * estimate until TTS has run.
 *
 * `direction` alternates over the KEPT clips, not over panel indexes, so a cut
 * panel doesn't hand two neighbours the same pan.
 */
export function planClips(inputs: ClipInput[]): ClipPlan {
  const ordered = [...inputs].sort((a, b) => a.panelIndex - b.panelIndex)

  const clips: PlannedClip[] = []
  const excluded: ExcludedPanel[] = []
  let start = 0

  for (const input of ordered) {
    const narration = input.narration?.trim() ?? ''
    if (!narration) {
      excluded.push({ panelId: input.panelId, panelIndex: input.panelIndex, reason: 'no-narration' })
      continue
    }
    if (!input.hasBbox) {
      excluded.push({ panelId: input.panelId, panelIndex: input.panelIndex, reason: 'no-bbox' })
      continue
    }

    const i = clips.length
    const emotion = emotionForKenBurns(input.emotion)
    const estimated = input.audioDurationSeconds === null
    const speech = input.audioDurationSeconds ?? estimateSpeechSeconds(narration)
    const pause = input.appliedPause ?? 0
    const duration = Math.max(0.05, pause + speech)

    clips.push({
      panelId: input.panelId,
      panelIndex: input.panelIndex,
      start,
      duration,
      pause,
      estimated,
      emotion,
      direction: i % 2 === 0 ? 'left-right' : 'right-left',
      zoomDirection: emotion === 'sadness' ? 'out' : 'in',
      crossfadeDur: i === 0 ? 0 : getTransition(emotion),
      effect: resolveEffect(input.effect),
    })
    start += duration
  }

  return { clips, excluded, totalDuration: start }
}
