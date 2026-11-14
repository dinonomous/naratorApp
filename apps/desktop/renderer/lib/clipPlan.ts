import type { RouterOutputs } from './trpcTypes'
import { hasBbox, planClips } from '~/features/video/clipPlan'

type Panel = RouterOutputs['panels']['listForChapter'][number]

/** The render's own clip plan for a chapter's panels, so the editor and the effects preview time clips exactly as the video does. */
export function planPanelClips(panels: Panel[]) {
  return planClips(
    panels.map((p) => ({
      panelId: p.id,
      panelIndex: p.panelIndex,
      narration: p.narration,
      emotion: p.emotion,
      audioDurationSeconds: p.durationSeconds,
      appliedPause: p.appliedPause,
      hasBbox: hasBbox(p),
      effect: p.videoEffect,
    })),
  )
}
