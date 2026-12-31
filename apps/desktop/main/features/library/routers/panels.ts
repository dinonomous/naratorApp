import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelRotationsRepo from '~/shared/db/repository/panelRotations'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as seriesRepo from '~/shared/db/repository/series'
import * as scenesRepo from '~/shared/db/repository/scenes'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import { clearPanelResults } from '../chapterMaintenance'
import { movePanelBoxes } from '../panelBoxes'
import { panelAnimationUrl, panelAudioUrl, panelUrl } from '~/shared/storage/server'
import { effectiveTrim, parseTrimBbox } from '~/shared/media/panelImage'
import { animationsForPanel } from '~/shared/media/panelAnimation'
import { listChapterAnimations } from '~/shared/db/repository/chapterImages'
import { MIN_BOX_SIZE } from '~/shared/media/panelGeometry'
import { hasChapterImage } from '~/shared/media/chapterImageSource'
import { cleanKey, cleanMode } from '~/features/cleaning/clean'
import { frameChapter } from '~/features/chunking/frame'
import { clamp } from '~/shared/math'

/** A box in whole image px, at least MIN_BOX_SIZE on each side. */
const bboxSchema = z
  .object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })
  .transform((b) => ({ x1: Math.round(b.x1), y1: Math.round(b.y1), x2: Math.round(b.x2), y2: Math.round(b.y2) }))
  .refine((b) => b.x2 - b.x1 >= MIN_BOX_SIZE && b.y2 - b.y1 >= MIN_BOX_SIZE, `A box needs at least ${MIN_BOX_SIZE}px on each side`)

/** A `[x1,y1,x2,y2]` trim tuple (panelImage's `parseTrimBbox`) as the box object the renderer reads. */
function asBox(t: [number, number, number, number] | null): { x1: number; y1: number; x2: number; y2: number } | null {
  return t && { x1: t[0], y1: t[1], x2: t[2], y2: t[3] }
}

/** `listForChapter` is the read model of the chapter views: one row per panel in reading order, with its latest results. */
export const panelsRouter = router({
  listForChapter: publicProcedure.input(z.object({ chapterId: z.number() })).query(({ input }) => {
    const panels = panelsRepo.listPanelsByChapter(input.chapterId)
    const ids = panels.map((p) => p.id)
    // One query per table for the whole chapter, not one per panel.
    const facesByPanel = panelFacesRepo.listByPanelIds(ids)
    const bubblesByPanel = panelBubblesRepo.listByPanelIds(ids)
    const visionByPanel = new Map(visionResultsRepo.listLatestVisionResultsByChapter(input.chapterId).map((r) => [r.panelId, r]))
    const narrationByPanel = new Map(
      narrationResultsRepo.listLatestNarrationResultsByChapter(input.chapterId, DEFAULT_LANGUAGE).map((r) => [r.panelId, r]),
    )
    const audioByPanel = new Map(audioResultsRepo.listLatestAudioResultsByChapter(input.chapterId).map((r) => [r.panelId, r]))
    const slug = chaptersRepo.getChapter(input.chapterId)?.seriesSlug
    const series = slug ? seriesRepo.getSeries(slug) : undefined
    const animations = listChapterAnimations(input.chapterId)
    const rotations = panelRotationsRepo.listForPanels(ids)

    return panels.map((panel) => {
      const vision = visionByPanel.get(panel.id)
      const narration = narrationByPanel.get(panel.id)
      const audio = narration ? audioByPanel.get(panel.id) : undefined

      const trimBbox = asBox(parseTrimBbox(panel.trimBbox))
      // What the render and the monitor actually frame: the hand trim, else the auto frame.
      const framed = asBox(effectiveTrim(panel))
      const turns = rotations.get(panel.id) ?? 0
      const cropWidth = framed ? framed.x2 - framed.x1 : (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0)
      const cropHeight = framed ? framed.y2 - framed.y1 : (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0)

      return {
        id: panel.id,
        panelIndex: panel.panelIndex,
        imageUrl: panelUrl(panel),
        // What the video render actually frames (see panelCropRaw's `framed`
        // option) — the hand trim, else the auto frame, else the full panel,
        // same as the render does. The editor's program monitor uses this pair so
        // it never disagrees with the export.
        // Text removal (features/cleaning) is video-only, so only the monitor's URL is the cleaned picture.
        framedImageUrl: panelUrl(panel, { framed: true, clean: cleanKey(panel, series), rotation: turns }),
        // The same frame WITHOUT text removal: cached and instant, where the cleaned one may run LaMa on request
        // (seconds per panel when its cache is stale). For previews that only show motion (EffectsDialog).
        framedPlainUrl: panelUrl(panel, { framed: true, rotation: turns }),
        // An animated panel (plan 36): its framed frames as a looping WebP, which the monitor plays. Null = still.
        framedAnimationUrl: animationsForPanel(panel, animations).length ? panelAnimationUrl(panel, turns) : null,
        keepText: panel.keepText,
        // Whether the series removes text at all (the editor shows the toggle only then), and whether THIS panel is cleaned.
        removeText: series?.removeText ?? 'off',
        textRemoved: cleanMode(panel, series) !== null,
        // The framed crop is served rotated upright (dev-labelled quarter turns), so an odd turn swaps its dimensions.
        framedWidth: turns % 2 === 1 ? cropHeight : cropWidth,
        framedHeight: turns % 2 === 1 ? cropWidth : cropHeight,
        bboxX1: panel.bboxX1,
        bboxY1: panel.bboxY1,
        bboxX2: panel.bboxX2,
        bboxY2: panel.bboxY2,
        videoEffect: panel.videoEffect,
        scene: vision?.scene ?? null,
        continuity: vision?.continuity ?? null,
        environment: vision?.environment ?? null,
        characterDialogue: vision?.characterDialogue ?? null,
        visionModel: vision?.model ?? null,
        isMeaningful: vision?.isMeaningful ?? null,
        skipReason: vision?.skipReason ?? null,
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

  // A hand-drawn panel, inserted at its reading-order slot (by its top edge).
  add: publicProcedure.input(z.object({ chapterId: z.number(), bbox: bboxSchema })).mutation(({ input }) => {
    const chapter = chaptersRepo.getChapter(input.chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${input.chapterId}` })
    if (!hasChapterImage(chapter)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Chapter has no raw image' })
    }
    const { x1, y1, x2, y2 } = input.bbox
    const panel = panelsRepo.insertPanelInOrder({
      chapterId: input.chapterId,
      sceneId: scenesRepo.getOrCreateDefaultScene(input.chapterId).id,
      bboxX1: x1,
      bboxY1: y1,
      bboxX2: x2,
      bboxY2: y2,
      width: x2 - x1,
      height: y2 - y1,
    })
    // Counted from the rows, like `remove`, so a stale count heals instead of drifting.
    chaptersRepo.updateChapter(input.chapterId, { panelCount: panelsRepo.listPanelsByChapter(input.chapterId).length })
    return { panelIndex: panel.panelIndex, panelId: panel.id }
  }),

  // The chunk canvas's Save: every moved box in one call (movePanelBoxes says what a move clears and keeps). Only
  // the rows: the new frame, faces and bubbles come from the castId run the canvas starts next
  // (pipeline.refreshCastId), in the background, so Save returns at once.
  updateBboxes: publicProcedure
    .input(z.object({ chapterId: z.number(), boxes: z.array(z.object({ panelId: z.number(), box: bboxSchema })).min(1) }))
    .mutation(({ input }) => ({ moved: movePanelBoxes(input.chapterId, input.boxes).length })),

  // The Frames tab's Auto-frame: the frame model over every panel without a hand frame (a chapter chunked
  // before the model existed, or after a model update). Hand frames are never touched.
  autoFrame: publicProcedure.input(z.object({ chapterId: z.number() })).mutation(({ input }) => frameChapter(input.chapterId)),

  // The hand video frame inside a panel, in the panel CROP's own pixels (0,0 at its top-left, like panel_faces),
  // clamped to the crop. It wins over the auto frame; `box: null` clears it, so the auto frame applies again.
  setTrimBbox: publicProcedure.input(z.object({ panelId: z.number(), box: bboxSchema.nullable() })).mutation(({ input }) => {
    const panel = panelsRepo.getPanel(input.panelId)
    if (!panel) throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${input.panelId}` })

    if (input.box === null) {
      panelsRepo.updatePanelTrimBbox(input.panelId, null)
      return { trimBbox: null }
    }

    const cropW = (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0)
    const cropH = (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0)
    const x1 = clamp(input.box.x1, 0, cropW)
    const y1 = clamp(input.box.y1, 0, cropH)
    const x2 = clamp(input.box.x2, 0, cropW)
    const y2 = clamp(input.box.y2, 0, cropH)
    if (x2 - x1 < MIN_BOX_SIZE || y2 - y1 < MIN_BOX_SIZE) {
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
