import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { identifyPanelRow, loadGallery } from './faceMatch'
import { refreshSeriesEmbeddings } from './faceEmbedding'
import type { StageRunContext } from '~/pipeline/types'

/**
 * `castId` stage: name every face in every panel of a chapter, writing one
 * `panel_faces` row per detection.
 *
 * **Runs first, ahead of vision.** It depends on nothing upstream — panels come
 * from chunking, and the gallery from previous chapters — so it can go first,
 * and going first is what lets vision and narration consume its output rather
 * than guess at the same question independently.
 *
 * That ordering has one real consequence. The cast is enrolled *during*
 * narration: the narrator flags who is worth registering and castRegistry
 * writes the reference image. So the gallery is always behind — on a series'
 * first chapters it is empty or too small and this stage has nothing to match
 * against. That is expected, not a failure: it skips, and later chapters do the
 * real work. A chapter identified early is worth re-running once the cast has
 * filled out, which is what `characters.identifyChapter` is for.
 *
 * Never fails the pipeline. Identification is additive information; a chapter
 * that can't be identified should still narrate, and a missing ONNX model or an
 * empty gallery must not block the run.
 */
export async function castIdStage(ctx: StageRunContext): Promise<void> {
  const panels = panelsRepo.listPanelsByChapter(ctx.chapterId)
  if (panels.length === 0) return

  // Enrolments from previous chapters may not have been embedded yet (the model
  // can be absent when a reference is written). Cheap when everything is
  // current — it only embeds what's missing.
  try {
    await refreshSeriesEmbeddings(ctx.seriesSlug)
  } catch (err) {
    console.warn(`[Cast ID] Could not refresh embeddings: ${(err as Error).message}`)
  }

  const gallery = loadGallery(ctx.seriesSlug)
  if (!gallery) {
    console.log(
      `[Cast ID] Skipping ${ctx.seriesSlug} #${ctx.chapterNumber}: gallery needs 2+ embedded cast members (has too few). ` +
        `Normal for early chapters — the cast is enrolled during narration.`,
    )
    ctx.onProgress?.(panels.length, panels.length, 'skipped — no cast gallery yet')
    return
  }

  ctx.onProgress?.(0, panels.length, `0/${panels.length} panels`)

  let identified = 0
  let faceCount = 0
  for (const [i, panel] of panels.entries()) {
    if (ctx.signal.aborted) return

    try {
      const faces = await identifyPanelRow(panel, gallery)
      panelFacesRepo.replaceForPanel(
        panel.id,
        faces.map((f) => ({
          x1: Math.round(f.box.x1),
          y1: Math.round(f.box.y1),
          x2: Math.round(f.box.x2),
          y2: Math.round(f.box.y2),
          name: f.name,
          best: f.best,
          gap: f.gap,
          detectConf: f.detectConf,
        })),
      )
      faceCount += faces.length
      identified += faces.filter((f) => f.name).length
    } catch (err) {
      // One unreadable panel shouldn't cost the whole chapter's identifications.
      console.warn(`[Cast ID] panel ${panel.panelIndex}: ${(err as Error).message}`)
    }

    ctx.onProgress?.(i + 1, panels.length, `${i + 1}/${panels.length} panels, ${identified} named`)
  }

  console.log(
    `[Cast ID] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${faceCount} faces, ${identified} named, ` +
      `${faceCount - identified} left unknown across ${panels.length} panels`,
  )
}
