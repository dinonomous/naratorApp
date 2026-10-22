import { castConfig } from '~/core/config'
import { openChapter } from '~/shared/media/panelImage'
import { frame, toGray } from './framing'
import { isTextOnlyPanel } from '~/shared/media/textOnlyPanel'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as castRepo from '~/shared/db/repository/castMembers'
import { embeddingModel, refreshSeriesEmbeddings } from './faceEmbedding'
import { groupFaces } from './faceGroups'
import {
  bubblesModelTag,
  detectAndEmbedFaces,
  detectPanel,
  loadGallery,
  matchGroup,
  nameFace,
  type DetectedFace,
  type FaceMatch,
  type Gallery,
} from './faceMatch'
import { fromBlob, meanVector, toBlob } from './faceVector'
import type { RawImage } from '~/shared/media/rawImage'
import type { Box } from '~/shared/media/panelGeometry'
import type { NewPanelBubble, NewPanelFace, Panel, PanelFace } from '~/shared/db/schema'
import type { FacebubbleDetections } from '~/ml/rfdetrDecode'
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
 * The gallery is always behind — on a series' first chapters it is empty and
 * there is nothing to match against. When that happens this stage still
 * DETECTS AND EMBEDS and leaves the names null, then GROUPS the unnamed faces
 * for someone to resolve (see groupChapterFaces). It used to return early
 * instead, which deadlocked a new series: no detection, no gallery, forever.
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
export async function castIdStage(
  ctx: StageRunContext,
  /**
   * `detect: false` is RE-IDENTIFICATION: name the faces already detected,
   * against the current gallery, and touch nothing else. A panel with no stored
   * faces is skipped instead of re-detected — that re-detection was the whole
   * of a re-run's cost (27s of GPU per chapter, for panels that had none), and
   * after a matching change only the naming has anything new to say.
   */
  opts: { detect?: boolean } = {},
): Promise<void> {
  const detect = opts.detect ?? true
  // Enrolments from previous chapters may not have been embedded yet (the model
  // can be absent when a reference is written). Cheap when everything is
  // current — it only embeds what's missing.
  try {
    await refreshSeriesEmbeddings(ctx.seriesSlug)
  } catch (err) {
    console.warn(`[Cast ID] Could not refresh embeddings: ${(err as Error).message}`)
  }

  // No gallery is NOT a reason to skip: DETECTION does not need one, only
  // naming does. Returning early here was a cold-start deadlock — the gallery
  // only grows from faces this stage finds, and the gallery gated detection.
  // Verified on morgana-and-oz #1: six stages ran, 0 panel_faces, 0 cast.
  const gallery = loadGallery(ctx.seriesSlug)
  if (!gallery) {
    console.log(
      `[Cast ID] ${ctx.seriesSlug} #${ctx.chapterNumber}: no gallery yet (needs 2+ embedded members) — ` +
        `detecting faces without naming them, then grouping them for resolution.`,
    )
  }

  const chapter = await openChapter(ctx.chapterId, ctx.signal)
  if (!chapter) return
  if (chapter.panels.length === 0) {
    chapter.close()
    return
  }

  const { panels } = chapter
  const cached = panelFacesRepo.listByPanelIds(panels.map((p) => p.id))
  const storedBubbles = panelBubblesRepo.listByPanelIds(panels.map((p) => p.id))
  // Groups someone already decided. A face in an IGNORED group is scenery by a
  // decision castId must not overrule face by face — and it sits in the kNN
  // pool voting "nobody", so it would otherwise vote on itself.
  const decidedGroups = new Set(
    faceGroupsRepo
      .listByChapter(ctx.chapterId)
      .filter(({ group }) => group.status !== 'unresolved')
      .map(({ group }) => group.id),
  )
  let done = 0
  let named = 0
  let faces = 0
  let reused = 0

  const bubblesTag = bubblesModelTag()

  const identify = async (panel: Panel): Promise<void> => {
    if (ctx.signal.aborted) return
    try {
      // Bubbles from this panel's own detection pass, when there is one: no second inference.
      let found: Detected | undefined
      // The panel's pixels, cut at most once per iteration (detection, bubbles and framing all want them).
      let cropMemo: Promise<RawImage | null> | undefined
      const getCrop = () => (cropMemo === undefined ? (cropMemo = chapter.crop(panel)) : cropMemo)
      // What the auto frame reads: the faces and bubble boxes as they stand AFTER this run's writes.
      let faceBoxes: Box[] = []
      let bubbleBoxes: Box[] | undefined
      // Bubbles AND free text: what decides a panel is only lettering (shared/media/textOnlyPanel.ts).
      let textBoxes: Box[] = []
      const cachedRows = cached.get(panel.id)
      const previous = reusableFaces(cachedRows)

      if (previous) {
        // Same boxes as last run: RE-IDENTIFY in place. Only an unnamed face
        // gets a new verdict — a named one is a decision castId must not
        // re-litigate (a human's tag, a resolved group, a confident earlier
        // match). Updating rather than replacing keeps every row's id, which
        // its group, a tagged reference and a person's rejection are keyed on.
        // `previous[i]` is `cachedRows[i]` as a DetectedFace, in order.
        reused++
        const rows = cachedRows!
        faceBoxes = rows
        const verdicts = gallery
          ? rows.flatMap((row, i) => {
              if (row.name || !previous[i].embedding) return []
              if (row.groupId && decidedGroups.has(row.groupId)) return []
              const match = nameFace(previous[i], gallery)
              // A person said "not this one" — never put it back.
              const name = match.name && !panelFacesRepo.isRejected(row, match.name) ? match.name : null
              return [{ id: row.id, name, best: match.best ?? '', gap: match.gap ?? 0 }]
            })
          : []
        panelFacesRepo.updateVerdicts(verdicts)
        const renamed = new Map(verdicts.map((v) => [v.id, v.name]))
        faces += rows.length
        named += rows.filter((r) => r.name ?? renamed.get(r.id)).length
      } else if (!detect) {
        // Re-identification only: nothing reusable here to name (bubbles are handled below).
        faceBoxes = cachedRows ?? []
      } else {
        // New boxes, so new rows: whatever was keyed on the old ones described
        // faces that no longer exist. Without a gallery every face is a box
        // with no verdict — the shape nameFace returns for a face it cannot
        // encode, so `toRow` writes name = NULL and grouping picks it up.
        found = await detectPanelFaces(await getCrop())
        const detected = found?.faces ?? []
        faceBoxes = detected.map((f) => f.box)
        const matches = detected.map((face) => (gallery ? nameFace(face, gallery) : { box: face.box, detectConf: face.detectConf }))
        panelFacesRepo.replaceForPanel(
          panel.id,
          matches.map((match, i) => toRow(match, detected[i])),
        )
        faces += matches.length
        named += matches.filter((m) => m.name).length
      }

      // Bubbles (the framing input) are a separate marker from faces: `panels.bubblesModel` says
      // whether THIS detector vintage ran, so a panel with zero bubbles is not re-detected every run.
      // A panel whose faces were reused (or `!detect`) pays one inference, once, and keeps ONLY the
      // bubbles: existing face rows, names and groups are never touched ("new runs only").
      if (panel.bubblesModel !== bubblesTag && !ctx.signal.aborted) {
        if (!found) {
          const image = await getCrop()
          if (image) {
            const { bubble, text_free } = await detectPanel(image)
            found = { faces: [], bubbles: { bubble, text_free }, width: image.width, height: image.height }
          }
        }
        if (found && !ctx.signal.aborted) {
          const { bubbles, width, height } = found
          const rows = [
            ...toBubbleRows('bubble', bubbles.bubble, width, height),
            ...toBubbleRows('text_free', bubbles.text_free, width, height),
          ]
          panelBubblesRepo.replaceForPanel(panel.id, rows, bubblesTag)
          textBoxes = rows
          bubbleBoxes = rows.filter((r) => r.kind === 'bubble')
        }
      } else {
        const stored = storedBubbles.get(panel.id) ?? []
        textBoxes = stored
        bubbleBoxes = stored.filter((r) => r.kind === 'bubble')
      }

      // Only lettering? Decided once the bubbles are known, and kept (`textOnly` null = not decided): the
      // chapter canvas shows it at the review stop, vision reads such a panel with OCR. Only a panel
      // with no face and some text needs its pixels looked at.
      let textOnly = panel.textOnly
      if (textOnly == null && bubbleBoxes && !ctx.signal.aborted) {
        const candidate = faceBoxes.length === 0 && textBoxes.length > 0
        const image = candidate ? await getCrop() : null
        if (!candidate || image) {
          textOnly = !!image && isTextOnlyPanel(image, 0, textBoxes)
          panelsRepo.updatePanelTextOnly(panel.id, textOnly)
        }
      }

      // Auto frame (features/cast/framing.ts): `autoTrimBbox` null = not computed. Runs on the stored boxes,
      // so tuning the rule later needs only that column cleared, never the model. Only kind 'bubble' feeds it.
      if (panel.autoTrimBbox == null && bubbleBoxes && !ctx.signal.aborted) {
        const image = await getCrop()
        if (image) {
          // A text-only panel is read by OCR and never becomes a clip, so it gets no frame search: full panel.
          const box = textOnly
            ? [0, 0, image.width, image.height]
            : frame(
                { width: image.width, height: image.height, gray: toGray(image), faces: faceBoxes, bubbles: bubbleBoxes },
                { ...castConfig.framing, minFacePx: castConfig.minFacePx },
              )
          panelsRepo.updatePanelAutoTrimBbox(panel.id, JSON.stringify(box))
        }
      }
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

  groupChapterFaces(
    ctx.seriesSlug,
    ctx.chapterId,
    ctx.chapterNumber,
    panels.map((p) => p.id),
  )

  console.log(
    `[Cast ID] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${faces} faces, ${named} named, ` +
      `${faces - named} left unknown across ${panels.length} panels (${reused} panels reused cached vectors)` +
      (gallery ? '' : ' — no gallery, so all of them are grouped for resolution'),
  )
}

/**
 * Clusters this chapter's still-unnamed faces into identity groups.
 *
 * Runs here because grouping is pure CLIP and needs no text, so the groups
 * exist the moment castId finishes — before vision and narration. That is what
 * lets a human resolve them without waiting for the expensive stages.
 *
 * Never throws: castId does not fail the pipeline, and grouping must not change
 * that. Exported so `characters.groups.regroup` re-runs it on cached vectors.
 */
export function groupChapterFaces(seriesSlug: string, chapterId: number, chapterNumber: number, panelIds: number[]): void {
  try {
    // Re-read: the `cached` map above is from BEFORE this run's verdicts.
    // A face already in a DECIDED group (named or ignored) is not re-clustered:
    // that decision stands, and `replaceForChapter` keeps the group. Without
    // this an ignored group's faces — unnamed by definition — came back as a
    // fresh unresolved group on every re-run.
    const decided = new Set(
      faceGroupsRepo
        .listByChapter(chapterId)
        .filter(({ group }) => group.status !== 'unresolved')
        .map(({ group }) => group.id),
    )
    const unnamed: PanelFace[] = []
    for (const rows of panelFacesRepo.listByPanelIds(panelIds).values()) {
      for (const face of rows) {
        if (face.name === null && face.embedding && !(face.groupId && decided.has(face.groupId))) unnamed.push(face)
      }
    }
    const tag = embeddingModel()
    if (unnamed.length === 0) {
      faceGroupsRepo.replaceForChapter(chapterId, [], {
        simThreshold: castConfig.groupSim,
        embeddingModel: tag,
      })
      return
    }

    const vectorOf = (face: PanelFace) => fromBlob(face.embedding as Buffer)
    const gallery = loadGallery(seriesSlug)
    const mean = gallery?.mean ?? meanVector(unnamed.map(vectorOf))
    const groups = groupFaces(unnamed, vectorOf, mean, castConfig.groupSim)
    faceGroupsRepo.replaceForChapter(
      chapterId,
      groups.map((g) => g.members.map((f) => f.id)),
      { simThreshold: castConfig.groupSim, embeddingModel: tag },
    )
    const namedGroups = gallery ? nameGroupsByVector(seriesSlug, chapterId, gallery) : 0
    console.log(
      `[Cast ID] ${seriesSlug} #${chapterNumber}: ${unnamed.length} unnamed faces -> ${groups.length} groups ` +
        `(${groups.filter((g) => g.members.length > 1).length} with more than one face)` +
        (namedGroups ? `, ${namedGroups} named from the gallery by group` : ''),
    )
  } catch (err) {
    console.warn(`[Cast ID] Face grouping failed (faces are still identified): ${(err as Error).message}`)
  }
}

/**
 * Names whole groups against the gallery, after the per-face pass has taken
 * what it could.
 *
 * The per-face pass asks "who is this one crop?" of a single 224px view, which
 * may be a bad angle or half a speech bubble. A group is several views of one
 * person, so its mean cancels that noise and asks the question the vectors can
 * actually answer. Measured on 29 hand-labelled groups: rank-1 86.2% by group
 * against 70.8% per face, and at `MIN_GAP` this names 52% of groups with no
 * wrong names, where per-face naming reached 21%.
 *
 * It deliberately does NOT enrol references. A vector match that turns into new
 * gallery references would compound its own errors — the failure mode this
 * whole change exists to stop. References still come only from a human or from
 * `castResolve`'s text decision.
 *
 * Only `unresolved` groups: a human's or the resolver's verdict is never
 * re-litigated. An unknown name (a member deleted since) is left alone.
 */
function nameGroupsByVector(seriesSlug: string, chapterId: number, gallery: Gallery): number {
  let named = 0
  for (const { group, faces } of faceGroupsRepo.listByChapter(chapterId)) {
    if (group.status !== 'unresolved') continue
    const vectors = faces.filter((f) => f.embedding).map((f) => fromBlob(f.embedding as Buffer))
    const match = matchGroup(vectors, gallery)
    if (!match?.name) continue
    const member = castRepo.findByNameOrAlias(seriesSlug, match.name)
    if (!member) continue
    // A person took this name off one of these faces: the group holds at least
    // one face that is NOT them, so naming it whole would undo the correction.
    if (faces.some((f) => panelFacesRepo.isRejected(f, member.name))) continue
    for (const face of faces) panelFacesRepo.setName(face.id, member.name)
    faceGroupsRepo.resolveAsNamed(group.id, member.id, 'model')
    named++
  }
  return named
}

type Detected = Awaited<ReturnType<typeof detectAndEmbedFaces>> & { width: number; height: number }

async function detectPanelFaces(image: RawImage | null): Promise<Detected | undefined> {
  return image ? { ...(await detectAndEmbedFaces(image)), width: image.width, height: image.height } : undefined
}

/** Integer rows clamped to the crop (a DETR box may poke past the edge); boxes with nothing left inside are dropped. */
function toBubbleRows(
  kind: NewPanelBubble['kind'],
  boxes: FacebubbleDetections['bubble'],
  width: number,
  height: number,
): Omit<NewPanelBubble, 'panelId' | 'model'>[] {
  return boxes.flatMap((b) => {
    const x1 = Math.max(0, Math.round(b.x1))
    const y1 = Math.max(0, Math.round(b.y1))
    const x2 = Math.min(width, Math.round(b.x2))
    const y2 = Math.min(height, Math.round(b.y2))
    return x2 > x1 && y2 > y1 ? [{ kind, x1, y1, x2, y2, conf: b.conf }] : []
  })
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
  if (rows.some((r) => r.embeddingModel !== embeddingModel())) return null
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
    embeddingModel: embeddingModel(),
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
