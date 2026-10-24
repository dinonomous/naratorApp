import type { RouterOutputs } from './trpcTypes'
import { planClips } from '~/features/video/clipPlan'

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
      hasBbox: p.bboxX1 !== null && p.bboxY1 !== null && p.bboxX2 !== null && p.bboxY2 !== null,
      effect: p.videoEffect,
    })),
  )
}
