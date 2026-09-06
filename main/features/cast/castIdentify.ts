import { castConfig } from '~/core/config'
import { openChapter, type ChapterImage } from '~/shared/media/panelImage'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { EMBEDDING_MODEL, refreshSeriesEmbeddings } from './faceEmbedding'
import { detectAndEmbedFaces, loadGallery, nameFace, type DetectedFace, type FaceMatch } from './faceMatch'
import { fromBlob, toBlob } from './faceVector'
import type { NewPanelFace, Panel, PanelFace } from '~/shared/db/schema'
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
 * narration: enrolment reads the faces THIS stage detected and asks who they
 * are. So the gallery is always behind — on a series' first chapters it is
 * empty and there is nothing to match against.
 *
 * When that happens this stage still DETECTS AND EMBEDS, and simply leaves the
 * names null. That is the whole bootstrap: unnamed faces are exactly what
 * enrolment consumes. It used to return early instead, which deadlocked a new
 * series — no detection meant no enrolment meant no gallery meant no detection.
 *
 * A chapter identified early is worth re-running once the cast has filled out,
 * which is what `characters.identifyChapter` is for — and the second run is
 * much cheaper, because it reuses the vectors the first one wrote (measured on
 * an 85-panel chapter: 123s cold, 27s re-run).
 *
 * Never fails the pipeline. Identification is additive information; a chapter
 * that can't be identified should still narrate, and a missing ONNX model or an
 * empty gallery must not block the run.
 */
export async function castIdStage(ctx: StageRunContext): Promise<void> {
  // Enrolments from previous chapters may not have been embedded yet (the model
  // can be absent when a reference is written). Cheap when everything is
  // current — it only embeds what's missing.
  try {
    await refreshSeriesEmbeddings(ctx.seriesSlug)
  } catch (err) {
    console.warn(`[Cast ID] Could not refresh embeddings: ${(err as Error).message}`)
  }

  // No gallery is NOT a reason to skip: DETECTION does not need one, only
  // naming does. Returning early here was a cold-start deadlock — enrolment
  // (narration's tail) names faces this stage detected, the gallery only grows
  // through enrolment, and the gallery gated detection. A brand-new series
  // therefore detected nothing, enrolled nobody, and stayed empty forever;
  // the only escape was tagging the first two characters by hand in the UI.
  // Verified on morgana-and-oz #1: six stages ran, 0 panel_faces, 0 cast.
  // So detect and embed regardless, and write the faces unnamed.
  const gallery = loadGallery(ctx.seriesSlug)
  if (!gallery) {
    console.log(
      `[Cast ID] ${ctx.seriesSlug} #${ctx.chapterNumber}: no gallery yet (needs 2+ embedded members) — ` +
        `detecting faces without naming them, so enrolment has something to work from.`,
    )
  }

  const chapter = await openChapter(ctx.chapterId)
  if (!chapter || chapter.panels.length === 0) return

  const { panels } = chapter
  const cached = panelFacesRepo.listByPanelIds(panels.map((p) => p.id))
  let done = 0
  let named = 0
  let faces = 0
  let reused = 0

  const identify = async (panel: Panel): Promise<void> => {
    if (ctx.signal.aborted) return
    try {
      const previous = reusableFaces(cached.get(panel.id))
      if (previous) reused++
      const detected = previous ?? (await detectPanelFaces(chapter, panel))
      // Without a gallery every face is a box with no verdict — the same shape
      // nameFace returns for a face it cannot encode, so `toRow` writes
      // name = NULL and castEnroll picks it up.
      const matches = detected.map((face) =>
        gallery ? nameFace(face, gallery) : { box: face.box, detectConf: face.detectConf },
      )

      panelFacesRepo.replaceForPanel(panel.id, matches.map((match, i) => toRow(match, detected[i])))
      faces += matches.length
      named += matches.filter((m) => m.name).length
    } catch (err) {
      // One unreadable panel shouldn't cost the whole chapter's identifications.
      console.warn(`[Cast ID] panel ${panel.panelIndex}: ${(err as Error).message}`)
    }
    ctx.onProgress?.(++done, panels.length, `${done}/${panels.length} panels, ${named} named`)
  }

  ctx.onProgress?.(0, panels.length, `0/${panels.length} panels`)
  try {
    await forEachConcurrent(panels, castConfig.panelConcurrency, identify)
  } finally {
    chapter.close()
  }

  console.log(
    `[Cast ID] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${faces} faces, ${named} named, ` +
      `${faces - named} left unknown across ${panels.length} panels (${reused} panels reused cached vectors)` +
      (gallery ? '' : ' — no gallery, so all of them are for enrolment to name'),
  )
}

async function detectPanelFaces(chapter: ChapterImage, panel: Panel): Promise<DetectedFace[]> {
  const image = chapter.crop(panel)
  return image ? detectAndEmbedFaces(image) : []
}

/**
 * Rows a previous run left that are still valid, or null to detect afresh.
 *
 * The boxes and vectors are a pure function of the panel crop, so re-running
 * against a grown gallery only needs the naming step. `panels.updateBbox` drops
 * these rows when the crop moves, and `embeddingModel` catches an encoder swap.
 *
 * ponytail: a panel where the detector found nothing has no rows to check, so
 * it is re-detected every run — 19 of 85 panels in the measured chapter, which
 * is all 27 seconds of its 27-second re-run. Fixing it needs a per-panel
 * "detector ran" marker; inferring it from the chapter having any rows at all
 * is NOT safe, because a cancelled run would then look complete and leave its
 * unreached panels permanently unidentified.
 */
function reusableFaces(rows: PanelFace[] | undefined): DetectedFace[] | null {
  if (!rows || rows.length === 0) return null
  if (rows.some((r) => r.embeddingModel !== EMBEDDING_MODEL)) return null
  return rows.map((r) => ({
    box: { x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2 },
    detectConf: r.detectConf,
    embedding: r.embedding ? fromBlob(r.embedding as Buffer) : null,
  }))
}

function toRow(match: FaceMatch, face: DetectedFace): Omit<NewPanelFace, 'panelId'> {
  return {
    x1: Math.round(match.box.x1),
    y1: Math.round(match.box.y1),
    x2: Math.round(match.box.x2),
    y2: Math.round(match.box.y2),
    name: match.name ?? null,
    best: match.best ?? '',
    gap: match.gap ?? 0,
    detectConf: match.detectConf,
    embedding: face.embedding ? toBlob(face.embedding) : null,
    embeddingModel: EMBEDDING_MODEL,
  }
}

/**
 * Runs `task` over `items` with at most `limit` in flight, in order.
 *
 * The detector's `session.run()` holds its worker thread for the whole forward
 * pass, so the only concurrency that pays is the caller preparing the next
 * panel's crop and encode while the current one is inside the model.
 */
async function forEachConcurrent<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) await task(items[next++])
  })
  await Promise.all(workers)
}
