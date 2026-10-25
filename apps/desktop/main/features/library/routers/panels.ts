import { app } from 'electron'
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as speakerLabelsRepo from '~/shared/db/repository/speakerLabels'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as seriesRepo from '~/shared/db/repository/series'
import * as scenesRepo from '~/shared/db/repository/scenes'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import { clearPanelResults } from '../chapterMaintenance'
import { panelAudioUrl, panelUrl } from '~/shared/storage/server'
import { effectiveTrim, parseTrimBbox } from '~/shared/media/panelImage'
import { hasChapterImage } from '~/shared/media/chapterImageSource'
import { cleanKey, cleanMode } from '~/features/cleaning/clean'
import { frameChapter } from '~/features/chunking/frame'

const bboxSchema = z.object({
  x1: z.number(),
  y1: z.number(),
  x2: z.number(),
  y2: z.number(),
})

/** Matches the renderer's own MIN_BOX_SIZE (bboxGeometry.ts) — a rect smaller than this isn't a deliberate framing choice. */
const MIN_TRIM_SIZE = 20

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/** A `[x1,y1,x2,y2]` trim tuple (panelImage's `parseTrimBbox`) as the box object the renderer reads. */
function asBox(t: [number, number, number, number] | null): { x1: number; y1: number; x2: number; y2: number } | null {
  return t && { x1: t[0], y1: t[1], x2: t[2], y2: t[3] }
}

/**
 * Read model the panel gallery / narration editor need — one row per panel
 * in a chapter, in reading order, joining each panel's latest vision +
 * narration + audio result (previously three separate repo reads the
 * renderer had no way to make at all — see UI_MIGRATION_PLAN.md §2.2).
 */
export const panelsRouter = router({
  listForChapter: publicProcedure.input(z.object({ chapterId: z.number() })).query(({ input }) => {
    const panels = panelsRepo.listPanelsByChapter(input.chapterId).sort((a, b) => a.panelIndex - b.panelIndex)

    // One query for the whole chapter's boxes rather than one per panel.
    const facesByPanel = panelFacesRepo.listByPanelIds(panels.map((p) => p.id))
    const bubblesByPanel = panelBubblesRepo.listByPanelIds(panels.map((p) => p.id))
    const speakersByPanel = speakerLabelsRepo.listByPanelIds(panels.map((p) => p.id))
    const slug = chaptersRepo.getChapter(input.chapterId)?.seriesSlug
    const series = slug ? seriesRepo.getSeries(slug) : undefined

    return panels.map((panel) => {
      const vision = visionResultsRepo.getLatestVisionResult(panel.id)
      const narration = narrationResultsRepo.getLatestNarrationResult(panel.id, DEFAULT_LANGUAGE)
      const audio = narration ? audioResultsRepo.getLatestAudioResult(panel.id) : undefined

      const trimBbox = asBox(parseTrimBbox(panel.trimBbox))
      // What the render and the monitor actually frame: the hand trim, else the auto frame.
      const framed = asBox(effectiveTrim(panel))

      return {
        id: panel.id,
        panelIndex: panel.panelIndex,
        imageUrl: panelUrl(panel),
        // What the video render actually frames (see panelCropRaw's `framed`
        // option) — the hand trim, else the auto frame, else the full panel,
        // same as the render does. The editor's program monitor uses this pair so
        // it never disagrees with the export.
        // Text removal (features/cleaning) is video-only, so only the monitor's URL is the cleaned picture.
        framedImageUrl: panelUrl(panel, { framed: true, clean: cleanKey(panel, series) }),
        // The same frame WITHOUT text removal: cached and instant, where the cleaned one may run LaMa on request
        // (seconds per panel when its cache is stale). For previews that only show motion (EffectsDialog).
        framedPlainUrl: panelUrl(panel, { framed: true }),
        keepText: panel.keepText,
        // Whether the series removes text at all (the editor shows the toggle only then), and whether THIS panel is cleaned.
        removeText: series?.removeText ?? 'off',
        textRemoved: cleanMode(panel, series) !== null,
        framedWidth: framed ? framed.x2 - framed.x1 : (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0),
        framedHeight: framed ? framed.y2 - framed.y1 : (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0),
        bboxX1: panel.bboxX1,
        bboxY1: panel.bboxY1,
        bboxX2: panel.bboxX2,
        bboxY2: panel.bboxY2,
        videoEffect: panel.videoEffect,
        scene: vision?.scene ?? null,
        environment: vision?.environment ?? null,
        characterDialogue: vision?.characterDialogue ?? null,
        isMeaningful: vision?.isMeaningful ?? null,
        // castId judged this panel to be only lettering: OCR reads it, the vision model never sees it, no clip.
        textOnly: panel.textOnly === true,
        extractionFailed: vision?.extractionFailed ?? false,
        narration: narration?.text ?? null,
        emotion: narration?.emotion ?? null,
        intensity: narration?.intensity ?? null,
        audioUrl: audio ? panelAudioUrl(panel.id, audio.id) : null,
        durationSeconds: audio?.durationSeconds ?? null,
        // Silence the render puts BEFORE this panel's line; the picture is
        // already moving through it, so a clip lasts pause + audio. The editor's
        // timeline needs it to match the exported runtime.
        appliedPause: audio?.appliedPause ?? null,
        // Face boxes are in the panel crop's own pixel space; the renderer
        // positions them as a fraction of the panel's own size, so it needs
        // that size here rather than the parent image's.
        panelWidth: (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0),
        panelHeight: (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0),
        // The video-framing rect, in the same panel-crop pixel space as
        // panelWidth/panelHeight above — null means "frame the full panel".
        trimBbox,
        // The auto frame (castId), same space; null = not computed yet. A hand `trimBbox` wins over it.
        autoTrimBbox: asBox(parseTrimBbox(panel.autoTrimBbox)),
        // Speech bubbles (kind 'bubble' only), same space — the editor draws them to show why the auto frame cut where it did.
        bubbles: (bubblesByPanel.get(panel.id) ?? [])
          .filter((b) => b.kind === 'bubble')
          .map((b) => ({ id: b.id, x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 })),
        // Hand-confirmed bubble -> speaker labels, with their own geometry; the card matches them onto the boxes above (cast/speakers.ts).
        speakerLabels: (speakersByPanel.get(panel.id) ?? []).map(({ bx1, by1, bx2, by2, speaker, thought, fx1, fy1, fx2, fy2 }) => ({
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
        faces: (facesByPanel.get(panel.id) ?? []).map((f) => ({
          id: f.id,
          x1: f.x1,
          y1: f.y1,
          x2: f.x2,
          y2: f.y2,
          name: f.name,
          best: f.best,
          gap: f.gap,
          detectConf: f.detectConf,
        })),
      }
    })
  }),

  // Deletes one panel and every result that depends on it — same cascade
  // `clearPanelResults` already gives `chapters.remove`, just scoped to a
  // single panel instead of every panel in a chapter. Remaining panels are
  // renumbered down to stay contiguous.
  remove: publicProcedure.input(z.number()).mutation(async ({ input: panelId }) => {
    const panel = panelsRepo.getPanel(panelId)
    if (!panel) return true
    await clearPanelResults(panelId)
    panelsRepo.deletePanel(panelId)
    // The count comes from the rows, not `panelCount - 1`, so a count an earlier failure left stale is corrected too.
    chaptersRepo.updateChapter(panel.chapterId, { panelCount: panelsRepo.renumberPanels(panel.chapterId) })
    return true
  }),

  // Draws a new panel bbox on the raw image and inserts it at its correct
  // reading-order position (by vertical position on the page), shifting
  // every panel below it down.
  add: publicProcedure.input(z.object({ chapterId: z.number(), bbox: bboxSchema })).mutation(({ input }) => {
    const chapter = chaptersRepo.getChapter(input.chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${input.chapterId}` })
    if (!hasChapterImage(chapter)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Chapter has no raw image' })
    }

    const newIndex = panelsRepo.countPanelsAbove(input.chapterId, input.bbox.y1) + 1
    panelsRepo.shiftPanelIndexesUp(input.chapterId, newIndex)

    const scene = scenesRepo.getOrCreateDefaultScene(input.chapterId)
    const panel = panelsRepo.insertPanel({
      chapterId: input.chapterId,
      sceneId: scene.id,
      panelIndex: newIndex,
      bboxX1: Math.round(input.bbox.x1),
      bboxY1: Math.round(input.bbox.y1),
      bboxX2: Math.round(input.bbox.x2),
      bboxY2: Math.round(input.bbox.y2),
      width: Math.round(input.bbox.x2 - input.bbox.x1),
      height: Math.round(input.bbox.y2 - input.bbox.y1),
    })
    chaptersRepo.updateChapter(input.chapterId, { panelCount: chapter.panelCount + 1 })
    return { panelIndex: panel.panelIndex, panelId: panel.id }
  }),

  // The panel card's speaker editor: who speaks each bubble, confirmed by a person. The whole panel is saved at once,
  // boxes included (see `speaker_labels`: the labels must outlive the detection rows they were drawn on).
  // Developer data collection: dev builds only (the renderer hides it behind SPEAKER_LABELLING).
  saveSpeakers: publicProcedure
    .input(
      z.object({
        panelId: z.number(),
        labels: z.array(
          z.object({
            bubble: bboxSchema,
            speaker: z.enum(['face', 'offscreen', 'narration']),
            face: bboxSchema.nullable(),
            thought: z.boolean().default(false),
          }),
        ),
      }),
    )
    .mutation(({ input }) => {
      if (app.isPackaged) throw new TRPCError({ code: 'FORBIDDEN', message: 'Speaker labelling is a development tool' })
      if (!panelsRepo.getPanel(input.panelId)) throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${input.panelId}` })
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

  // Moves/resizes an existing panel's bbox. Nothing to re-crop: the bbox *is*
  // the panel, so every consumer (gallery, vision, video) sees the new framing
  // on its next read. No stored crop to invalidate.
  //
  // `panel_faces` is the exception and must be dropped. Its boxes are in the
  // panel crop's own pixel space and its embeddings describe those boxes, so
  // moving the crop leaves both pointing at the wrong pixels — the renderer
  // draws stale rectangles, and castId would reuse stale vectors.
  updateBbox: publicProcedure.input(z.object({ panelId: z.number(), bbox: bboxSchema })).mutation(async ({ input }) => {
    const panel = panelsRepo.getPanel(input.panelId)
    if (!panel) throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${input.panelId}` })

    const oldX1 = panel.bboxX1 ?? 0
    const oldY1 = panel.bboxY1 ?? 0
    const newX1 = Math.round(input.bbox.x1)
    const newY1 = Math.round(input.bbox.y1)
    const newX2 = Math.round(input.bbox.x2)
    const newY2 = Math.round(input.bbox.y2)

    // Before the bbox write, so `updated` (returned below) already carries the cleared markers.
    panelBubblesRepo.clearForPanel(input.panelId)
    speakerLabelsRepo.clearForPanel(input.panelId)
    const updated = panelsRepo.updatePanelBbox(input.panelId, {
      bboxX1: newX1,
      bboxY1: newY1,
      bboxX2: newX2,
      bboxY2: newY2,
    })!
    panelFacesRepo.deleteByPanel(input.panelId)

    // trimBbox is stored relative to the crop's own top-left corner, which
    // just moved in raw-image space — shift it back by the same delta so it
    // keeps pointing at the same pixels, then clamp to the (possibly
    // resized) crop. Drop it if nothing recognizable survives: unlike
    // panel_faces (which any bbox edit invalidates outright), a hand-drawn
    // framing rect is worth trying to keep.
    const oldTrim = asBox(parseTrimBbox(panel.trimBbox))
    if (oldTrim) {
      const dx = newX1 - oldX1
      const dy = newY1 - oldY1
      const cropW = newX2 - newX1
      const cropH = newY2 - newY1
      const x1 = clamp(oldTrim.x1 - dx, 0, cropW)
      const y1 = clamp(oldTrim.y1 - dy, 0, cropH)
      const x2 = clamp(oldTrim.x2 - dx, 0, cropW)
      const y2 = clamp(oldTrim.y2 - dy, 0, cropH)
      const survived = x2 - x1 >= MIN_TRIM_SIZE && y2 - y1 >= MIN_TRIM_SIZE
      panelsRepo.updatePanelTrimBbox(input.panelId, survived ? JSON.stringify([x1, y1, x2, y2]) : null)
    }

    // The auto frame was cleared with the bubbles: the frame model draws it again for the new crop (a hand
    // frame that survived is kept, and frameChapter skips it). Without the model, castId's rule fills it later.
    await frameChapter(updated.chapterId, { panelIds: [input.panelId] }).catch((err) =>
      console.warn(`[panels] frame model skipped for panel ${input.panelId}: ${err instanceof Error ? err.message : String(err)}`),
    )
    const framed = panelsRepo.getPanel(input.panelId) ?? updated
    return { ...framed, imageUrl: panelUrl(framed) }
  }),

  // The Frames tab's Auto-frame: the frame model over every panel without a hand frame (a chapter chunked
  // before the model existed, or after a model update). Hand frames are never touched.
  autoFrame: publicProcedure.input(z.object({ chapterId: z.number() })).mutation(({ input }) => frameChapter(input.chapterId)),

  // The video-framing rect inside a panel — hand-drawn here, later
  // model-predicted. Coordinates are in the panel CROP's own pixel space
  // (0,0 at the panel's own top-left), same as panel_faces, clamped to the
  // crop. `box: null` clears it, falling back to the full panel for video.
  setTrimBbox: publicProcedure.input(z.object({ panelId: z.number(), box: bboxSchema.nullable() })).mutation(({ input }) => {
    const panel = panelsRepo.getPanel(input.panelId)
    if (!panel) throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${input.panelId}` })

    if (input.box === null) {
      panelsRepo.updatePanelTrimBbox(input.panelId, null)
      return { trimBbox: null }
    }

    const cropW = (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0)
    const cropH = (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0)
    const x1 = clamp(Math.round(input.box.x1), 0, cropW)
    const y1 = clamp(Math.round(input.box.y1), 0, cropH)
    const x2 = clamp(Math.round(input.box.x2), 0, cropW)
    const y2 = clamp(Math.round(input.box.y2), 0, cropH)
    if (x2 - x1 < MIN_TRIM_SIZE || y2 - y1 < MIN_TRIM_SIZE) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Framing rect is too small' })
    }

    panelsRepo.updatePanelTrimBbox(input.panelId, JSON.stringify([x1, y1, x2, y2]))
    return { trimBbox: { x1, y1, x2, y2 } }
  }),

  // Opts one panel out of the series' text removal (or back in). Video-only; vision never sees the cleaned crop.
  setKeepText: publicProcedure.input(z.object({ panelId: z.number(), keepText: z.boolean() })).mutation(({ input }) => {
    if (!panelsRepo.updatePanelKeepText(input.panelId, input.keepText))
      throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${input.panelId}` })
    return { keepText: input.keepText }
  }),
})
