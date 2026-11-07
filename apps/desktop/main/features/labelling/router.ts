import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router } from '~/trpc/trpc'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as speakerLabelsRepo from '~/shared/db/repository/speakerLabels'
import * as textLabelsRepo from '~/shared/db/repository/textLabels'
import { devProcedure } from './dev'

/**
 * labelling.* — the dev-only label editors on the Cast ID view (plan 29): who speaks each bubble
 * (docs/training/speaker-assignment.md) and every piece of free text the facebubble model should have found.
 * Every route is a devProcedure. Boxes are in the panel crop's own pixel space, like panel_bubbles.
 */

const bbox = z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })

function requirePanel(panelId: number) {
  const panel = panelsRepo.getPanel(panelId)
  if (!panel) throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${panelId}` })
  return panel
}

export const labellingRouter = router({
  /** One read per chapter: each panel's saved labels and the detector's free-text boxes the text editor starts from. */
  chapter: devProcedure.input(z.object({ chapterId: z.number() })).query(({ input }) => {
    const chapter = chaptersRepo.getChapter(input.chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${input.chapterId}` })
    const ids = panelsRepo.listPanelsByChapter(chapter.id).map((p) => p.id)
    const bubbles = panelBubblesRepo.listByPanelIds(ids)
    const speakers = speakerLabelsRepo.listByPanelIds(ids)
    const text = textLabelsRepo.listByPanelIds(ids)
    return {
      seriesSlug: chapter.seriesSlug,
      chapterNumber: chapter.chapterNumber,
      reviewedPanels: textLabelsRepo.countReviewedPanels(),
      labelledPanels: speakerLabelsRepo.countLabelledPanels(),
      panels: ids.map((panelId) => ({
        panelId,
        speakerLabels: (speakers.get(panelId) ?? []).map(({ bx1, by1, bx2, by2, speaker, thought, fx1, fy1, fx2, fy2 }) => ({
          bx1,
          by1,
          bx2,
          by2,
          speaker,
          thought,
          fx1,
          fy1,
          fx2,
          fy2,
        })),
        detectedText: (bubbles.get(panelId) ?? []).filter((b) => b.kind === 'text_free').map(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 })),
        // null = nobody has checked this panel's text yet
        textReview: text.get(panelId) ?? null,
      })),
    }
  }),

  // Who speaks each bubble, confirmed by a person. The whole panel is saved at once, boxes included (see
  // `speaker_labels`: the labels must outlive the detection rows they were drawn on).
  saveSpeakers: devProcedure
    .input(
      z.object({
        panelId: z.number(),
        labels: z.array(
          z.object({
            bubble: bbox,
            speaker: z.enum(['face', 'offscreen', 'narration']),
            face: bbox.nullable(),
            thought: z.boolean().default(false),
          }),
        ),
      }),
    )
    .mutation(({ input }) => {
      requirePanel(input.panelId)
      const bad = input.labels.find((l) => (l.speaker === 'face') !== (l.face !== null))
      if (bad)
        throw new TRPCError({ code: 'BAD_REQUEST', message: `A '${bad.speaker}' label ${bad.face ? 'must not' : 'must'} carry a face box` })
      const r = Math.round
      speakerLabelsRepo.replaceForPanel(
        input.panelId,
        input.labels.map(({ bubble: b, speaker, face: f, thought }) => ({
          bx1: r(b.x1),
          by1: r(b.y1),
          bx2: r(b.x2),
          by2: r(b.y2),
          speaker,
          thought: speaker !== 'narration' && thought,
          fx1: f && r(f.x1),
          fy1: f && r(f.y1),
          fx2: f && r(f.x2),
          fy2: f && r(f.y2),
        })),
      )
      return { labelledPanels: speakerLabelsRepo.countLabelledPanels() }
    }),

  // A panel's checked free text: the FULL set (kept + drawn), and whether it is only lettering.
  saveText: devProcedure.input(z.object({ panelId: z.number(), textOnly: z.boolean(), boxes: z.array(bbox) })).mutation(({ input }) => {
    const panel = requirePanel(input.panelId)
    const w = (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0)
    const h = (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0)
    const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, Math.round(v)))
    const boxes = input.boxes.map((b) => ({ x1: clamp(b.x1, w), y1: clamp(b.y1, h), x2: clamp(b.x2, w), y2: clamp(b.y2, h) }))
    if (boxes.some((b) => b.x2 <= b.x1 || b.y2 <= b.y1))
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'A text box is empty or outside the panel' })
    textLabelsRepo.replaceForPanel(panel.id, input.textOnly, boxes)
    return { reviewedPanels: textLabelsRepo.countReviewedPanels() }
  }),
})
