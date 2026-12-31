import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router } from '~/trpc/trpc'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as speakerLabelsRepo from '~/shared/db/repository/speakerLabels'
import * as textLabelsRepo from '~/shared/db/repository/textLabels'
import * as panelRotationsRepo from '~/shared/db/repository/panelRotations'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import type { PanelFace } from '~/shared/db/schema'
import { groupLabels } from '~/shared/faceGroupLabels'
import { devProcedure } from './dev'
import {
  buildVisionSuggestions,
  listChapterCharacters,
  parseDialogue,
  rewriteDialogueSpeakers,
  type DialogueReplacement,
} from './visionSuggestions'
import { assignDetectedFace } from '~/features/cast/castFaces'
import { embeddingModel } from '~/features/cast/faceEmbedding'

/**
 * labelling.* — the dev-only label editors on the Cast ID view (plan 29): who speaks each bubble
 * (docs/training/speaker-assignment.md), every piece of free text the facebubble model should have found, and
 * each panel's clockwise rotation needed to make it upright. Every route is a devProcedure. Boxes are in the
 * panel crop's own pixel space, like panel_bubbles.
 */

const bbox = z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })

function requirePanel(panelId: number) {
  const panel = panelsRepo.getPanel(panelId)
  if (!panel) throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${panelId}` })
  return panel
}

export const labellingRouter = router({
  /** One read per chapter: saved labels, detector text, and the dev-only Vision check suggestions. */
  chapter: devProcedure.input(z.object({ chapterId: z.number() })).query(({ input }) => {
    const chapter = chaptersRepo.getChapter(input.chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${input.chapterId}` })
    const panelRows = panelsRepo.listPanelsByChapter(chapter.id)
    const ids = panelRows.map((p) => p.id)
    const bubbles = panelBubblesRepo.listByPanelIds(ids)
    const faces = panelFacesRepo.listByPanelIds(ids)
    const speakers = speakerLabelsRepo.listByPanelIds(ids)
    const text = textLabelsRepo.listByPanelIds(ids)
    const rotations = panelRotationsRepo.listForPanels(ids)
    const visionByPanel = new Map(visionResultsRepo.listLatestVisionResultsByChapter(chapter.id).map((r) => [r.panelId, r]))
    // The exact labels Vision saw (`chapterFaceLabeller` in features/vision/vision.ts): cast name, else #N for an
    // unresolved group. Uses the shared helper so the dev check and Vision always name the same group the same way.
    const groups = faceGroupsRepo.listByChapter(chapter.id).map(({ group }) => group)
    const labels = groupLabels(groups.map((g) => g.id))
    const undecided = new Set(groups.filter((g) => g.status === 'unresolved').map((g) => g.id))
    const faceLabel = (f: PanelFace): string | null =>
      f.name ?? (f.groupId !== null && undecided.has(f.groupId) ? (labels.get(f.groupId) ?? null) : null)
    const visionPanels = panelRows.map((panel) => {
      const vision = visionByPanel.get(panel.id)
      return {
        panelId: panel.id,
        panelIndex: panel.panelIndex,
        panelWidth: Math.max(0, (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0)),
        panelHeight: Math.max(0, (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0)),
        bubbles: (bubbles.get(panel.id) ?? []).filter((b) => b.kind === 'bubble').map(({ id, x1, y1, x2, y2 }) => ({ id, x1, y1, x2, y2 })),
        faces: (faces.get(panel.id) ?? []).map((f) => ({
          id: f.id,
          x1: f.x1,
          y1: f.y1,
          x2: f.x2,
          y2: f.y2,
          label: faceLabel(f),
        })),
        dialogue: vision?.characterDialogue ?? null,
        model: vision?.model ?? null,
      }
    })
    const suggestions = buildVisionSuggestions(visionPanels)
    const characters = listChapterCharacters(visionPanels)
    return {
      seriesSlug: chapter.seriesSlug,
      chapterNumber: chapter.chapterNumber,
      reviewedPanels: textLabelsRepo.countReviewedPanels(),
      labelledPanels: speakerLabelsRepo.countLabelledPanels(),
      rotationChecked: panelRotationsRepo.countCheckedPanels(),
      characters,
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
        // null = nobody has checked this panel's orientation yet; 0-3 = clockwise quarter turns to make it upright
        rotation: rotations.get(panelId) ?? null,
        vision: suggestions.get(panelId) ?? null,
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
        // Dev-only Vision check: rewrite only the stored dialogue's speaker prefixes for changed mapped lines.
        vision: z
          .array(
            z.object({
              line: z.number().int().min(0),
              speaker: z.string().trim().min(1).max(120).nullable(),
              thought: z.boolean(),
            }),
          )
          .max(500)
          .optional(),
      }),
    )
    .mutation(({ input }) => {
      requirePanel(input.panelId)
      const bad = input.labels.find((l) => (l.speaker === 'face') !== (l.face !== null))
      if (bad)
        throw new TRPCError({ code: 'BAD_REQUEST', message: `A '${bad.speaker}' label ${bad.face ? 'must not' : 'must'} carry a face box` })

      let nextDialogue: string | null = null
      if (input.vision?.length) {
        const latest = visionResultsRepo.getLatestByPanel(input.panelId)
        if (latest) {
          const raw = latest.characterDialogue ?? ''
          const count = parseDialogue(raw).length
          const replacements = Array<DialogueReplacement>(count).fill(null)
          for (const change of input.vision) {
            if (change.line >= count)
              throw new TRPCError({ code: 'BAD_REQUEST', message: `Vision dialogue has no line ${change.line + 1}` })
            replacements[change.line] = { speaker: change.speaker, thought: change.thought }
          }
          const next = rewriteDialogueSpeakers(raw, replacements)
          if (next !== raw) nextDialogue = next
        }
      }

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
      const visionUpdated = nextDialogue !== null && visionResultsRepo.updateCharacterDialogue(input.panelId, nextDialogue)
      return { labelledPanels: speakerLabelsRepo.countLabelledPanels(), visionUpdated }
    }),

  // A hand-drawn face box for a speaker the detector missed: persist it as a panel_faces row and enrol its crop
  // as a reference on the chosen character, so it can carry a tag like any detected face. Dev builds only.
  tagDrawnFace: devProcedure
    .input(
      z.object({
        panelId: z.number(),
        box: bbox,
        name: z.string().trim().min(1).max(120),
        description: z.string().max(1000).optional(),
        mode: z.enum(['replace', 'add']).default('replace'),
      }),
    )
    .mutation(async ({ input }) => {
      const panel = requirePanel(input.panelId)
      const w = (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0)
      const h = (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0)
      const x1 = Math.round(input.box.x1)
      const y1 = Math.round(input.box.y1)
      const x2 = Math.round(input.box.x2)
      const y2 = Math.round(input.box.y2)
      if (x1 < 0 || y1 < 0 || x2 > w || y2 > h || x2 - x1 < 8 || y2 - y1 < 8)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'The drawn face box is empty or outside the panel' })
      const face = panelFacesRepo.insertManualFace(panel.id, { x1, y1, x2, y2 }, embeddingModel())
      try {
        const member = await assignDetectedFace({
          faceId: face.id,
          name: input.name,
          description: input.description,
          mode: input.mode,
        })
        return { faceId: face.id, name: member.name }
      } catch (err) {
        panelFacesRepo.deleteFace(face.id)
        throw err
      }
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

  // A panel's checked orientation: clockwise quarter turns (0-3) to make it upright. 0 is a real label, not "unchecked".
  saveRotation: devProcedure
    .input(z.object({ panelId: z.number(), quarterTurns: z.number().int().min(0).max(3) }))
    .mutation(({ input }) => {
      requirePanel(input.panelId)
      panelRotationsRepo.setForPanel(input.panelId, input.quarterTurns)
      return { rotationChecked: panelRotationsRepo.countCheckedPanels() }
    }),
})
