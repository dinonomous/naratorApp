import fsp from 'fs/promises'
import { config } from '~/core/config'
import { encodePanelImage, fitPanelImageSize } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import { currentAgent } from '~/shared/llm/agentQueue'
import {
  PANEL_VISION_SYSTEM,
  PanelVisionBatchSchema,
  buildBatchParts,
  buildSheetBatchParts,
  type FaceDispute,
  type PanelVisionOut,
  type TextLine,
} from './panelVision'
import { batchesToRedo } from './disputes'
import { createVisionGraph, placeholderFacts, planBatches, type EncodedPanel, type VisionFacts } from './graph'
import sharp from 'sharp'
import { panelAnimationFrames, panelCropFile, panelCropRaw } from '~/shared/media/panelImage'
import { pickKeyFrames } from '~/shared/media/panelAnimation'
import { rawInput, type RawImage } from '~/shared/media/rawImage'
import { tmpFile } from '~/shared/storage'
import { readTextOnlyPanels } from './textOnly'
import { getVisionImageLayout } from '~/shared/settings'
import { composeSheet } from './sheet'
import { panelFacesToTags } from '~/shared/media/panelAnnotate'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import { groupLabels } from '~/shared/faceGroupLabels'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { TEXT_ONLY_MODEL } from '~/shared/db/repository/visionResults'
import type { Panel } from '~/shared/db/schema'
import {
  SHEET_MAX_EDGE,
  SHEET_MAX_EDGE_AGENT,
  sheetDensityGroups,
  type SheetLayoutOptions,
  type VisionImageLayout,
} from '~/shared/media/sheetLayout'
import type { StageRunContext } from '~/pipeline/types'

/** Above this share of unusable panels the chapter is not worth narrating. */
const MAX_FAILED_PANEL_SHARE = 0.25

/**
 * Who a face is, as the vision model is told: its name, or — for an unnamed face castId put in a group nobody
 * has decided yet — the group's chapter-local label (`#3`). Vision writes that label as the speaker; the narrator
 * describes that person in words and castResolve names the group from the narration. Ignored groups are scenery: no label.
 */
function chapterFaceLabeller(chapterId: number): (face: { name: string | null; groupId: number | null }) => string | null {
  const groups = faceGroupsRepo.listByChapter(chapterId).map(({ group }) => group)
  const labels = groupLabels(groups.map((g) => g.id))
  const undecided = new Set(groups.filter((g) => g.status === 'unresolved').map((g) => g.id))
  return (face) => face.name ?? (face.groupId !== null && undecided.has(face.groupId) ? (labels.get(face.groupId) ?? null) : null)
}

/** Frames vision sees of an animated panel, the first included. Each is billed like a panel (~1,070 tokens on Gemini). */
const ANIMATION_KEY_FRAMES = 4

/**
 * An animated panel's other key frames as data URLs, in playback order (plan 36), or undefined for a still panel.
 * Frames are compared on a 32x32 grey thumbnail; `pickKeyFrames` keeps the ones most unlike the still and each other.
 */
async function laterKeyFrames(panel: Panel): Promise<string[] | undefined> {
  const anim = await panelAnimationFrames(panel)
  if (!anim || anim.delaysMs.length < 2) return undefined
  const thumb = (raw: RawImage) => sharp(raw.data, rawInput(raw)).resize(32, 32, { fit: 'fill' }).greyscale().raw().toBuffer()
  const thumbs: Buffer[] = []
  for (let k = 0; k < anim.delaysMs.length; k++) thumbs.push(await thumb(await anim.frame(k)))
  // The still crop is the image vision already gets: picks start from it, so none repeats what it shows.
  const still = await panelCropRaw(panel)
  if (!still) return undefined
  thumbs.push(await thumb(still))
  const distance = (a: number, b: number) => {
    let sum = 0
    for (let i = 0; i < thumbs[a].length; i++) sum += Math.abs(thumbs[a][i] - thumbs[b][i])
    return sum
  }
  const seed = thumbs.length - 1
  const picks = pickKeyFrames(thumbs.length, ANIMATION_KEY_FRAMES, distance, seed).filter((k) => k !== seed)
  const urls: string[] = []
  for (const k of picks) {
    const raw = await anim.frame(k)
    const file = tmpFile('.png')
    try {
      await sharp(raw.data, rawInput(raw)).png().toFile(file)
      const encoded = await encodePanelImage(file, config.panelMaxPx)
      if (encoded) urls.push(encoded.dataUrl)
    } finally {
      await fsp.rm(file, { force: true }).catch(() => {})
    }
  }
  return urls.length ? urls : undefined
}

/** Crop, tag with castId's faces (names, or `#N` labels), and encode one panel. Null when the crop or encode fails. */
async function encodePanel(panel: Panel, labelOf: ReturnType<typeof chapterFaceLabeller>, keepJpeg: boolean): Promise<EncodedPanel | null> {
  const imagePath = await panelCropFile(panel)
  if (!imagePath) return null

  try {
    const faces = panelFacesRepo.listByPanel(panel.id).map((f) => ({ ...f, name: labelOf(f) }))
    const faceTags = panelFacesToTags(panel, faces)
    const castNames = [...new Set(faces.map((f) => f.name).filter((n): n is string => Boolean(n)))]
    const encoded = await encodePanelImage(imagePath, config.panelMaxPx, faceTags)
    if (!encoded) return null
    return {
      panelDbId: panel.id,
      panelId: panel.panelIndex,
      sentWidth: encoded.sentWidth,
      sentHeight: encoded.sentHeight,
      dataUrl: encoded.dataUrl,
      laterFrames: await laterKeyFrames(panel),
      castNames,
      ...(keepJpeg ? { jpeg: encoded.jpeg } : {}),
    }
  } finally {
    await fsp.rm(imagePath, { force: true }).catch(() => {})
  }
}

function toVisionFacts(info: EncodedPanel, out: PanelVisionOut): VisionFacts {
  return {
    panelDbId: info.panelDbId,
    panelId: info.panelId,
    scene: out.scene ?? '',
    continuity: out.continuity ?? '',
    environment: out.environment ?? '',
    characterDialogue: out.character_dialogue ?? '',
    isMeaningful: out.is_meaningful ?? true,
    extractionFailed: false,
    skipReason: out.skip_reason || null,
  }
}

/** Sheet mode: the batch as one image. A batch with no usable image falls back to the plain parts. */
async function sheetParts(
  items: EncodedPanel[],
  isChapterOpen: boolean,
  texts: TextLine[],
  options?: SheetLayoutOptions,
): Promise<ContentPart[]> {
  const cells = items.filter((i) => i.jpeg).map((panel, n) => ({ label: `P${n + 1}`, panel }))
  if (cells.length === 0) return buildBatchParts(items, isChapterOpen, texts)
  const { dataUrl, geometry } = await composeSheet(
    cells.map(({ label, panel }) => ({ label, jpeg: panel.jpeg!, width: panel.sentWidth, height: panel.sentHeight })),
    options,
  )
  console.log(
    `[Vision Stage] sheet ${geometry.width}x${geometry.height} (${cells.length} cells, panels at ${geometry.scale.toFixed(2)}x, ` +
      `${geometry.cols}x${geometry.rows}, max ${options?.maxEdge ?? SHEET_MAX_EDGE}px)`,
  )
  return buildSheetBatchParts(
    items,
    dataUrl,
    cells.map(({ label, panel }) => ({ label, panelId: panel.panelId })),
    isChapterOpen,
    texts,
  )
}

/** One vision call for one batch. Throws when the batch fails outright; the graph decides what that costs. */
async function analyzeBatch(
  llm: LLMService,
  items: EncodedPanel[],
  isChapterOpen: boolean,
  texts: TextLine[],
  disputes: FaceDispute[] | null,
  layout: VisionImageLayout,
  sheetOptions?: SheetLayoutOptions,
): Promise<VisionFacts[]> {
  const contentParts: ContentPart[] =
    layout === 'sheet' ? await sheetParts(items, isChapterOpen, texts, sheetOptions) : buildBatchParts(items, isChapterOpen, texts)

  // Require every panel of the batch back BY ID. A count check is not enough:
  // an entry for the wrong panel plus a dropped real panel would pass. A
  // schema-valid `{"panels": []}` fails here too.
  const expected = items.map((i) => i.panelId)
  const result = await llm.generateParsedWithContent(contentParts, PanelVisionBatchSchema, {
    accept: (value) => expected.every((id) => value.panels?.some((p) => p.panel_id === id)),
    system: PANEL_VISION_SYSTEM,
  })

  disputes?.push(...(result.face_disputes ?? []))
  const parsed = new Map(result.panels.map((p) => [p.panel_id, p]))
  return items.map((info) => {
    const out = parsed.get(info.panelId)
    return out ? toVisionFacts(info, out) : placeholderFacts(info.panelDbId, info.panelId, 'LLM omitted panel')
  })
}

export interface VisionHooks {
  /**
   * C3, only while the series job's policy has faceCheck on: gets the tags vision disputed, returns the DB ids of the
   * panels whose face was retagged. Injected by pipeline/run.ts (vision must not import cast).
   */
  reconcile?: (disputes: FaceDispute[]) => Promise<number[]>
}

export async function visionStage(ctx: StageRunContext, hooks: VisionHooks = {}): Promise<void> {
  console.log(`[Vision Stage] Starting vision processing for ${ctx.seriesSlug} #${ctx.chapterNumber}`)
  const panels = panelsRepo.listPanelsByChapter(ctx.chapterId).sort((a, b) => a.panelIndex - b.panelIndex)
  if (panels.length === 0) {
    console.log(`[Vision Stage] No panels found for chapter #${ctx.chapterNumber}`)
    return
  }

  // Before the first paid call, like every model a flow needs: an unset slot must fail here, not after the OCR pass.
  const llm = new LLMService({ slot: 'vision', signal: ctx.signal })
  const layout = getVisionImageLayout()
  ctx.onProgress?.(0, panels.length, `0/${panels.length} panels`)

  // Lone bubbles and caption cards are read locally; the vision model's batches are planned over
  // what is left, so it goes straight to the next drawn panel.
  const { read, rest } = await readTextOnlyPanels(panels, ctx.signal)
  for (const pf of read) {
    const { panelDbId, panelId: _index, ...row } = pf
    visionResultsRepo.insertVisionResult({ panelId: panelDbId, model: TEXT_ONLY_MODEL, ...row })
  }

  // The OCR lines also go into the batches as text, in their place in the sequence: they explain the art around them.
  const texts = read.map((pf) => ({ panelId: pf.panelId, text: pf.characterDialogue ?? '' }))
  // Sheets are denser and larger on direct API runs; agent/MCP requests keep the 2000px many-image limit.
  const sheetOptions: SheetLayoutOptions | undefined =
    layout === 'sheet' ? { maxEdge: currentAgent() ? SHEET_MAX_EDGE_AGENT : SHEET_MAX_EDGE } : undefined
  const densityOptions = layout === 'sheet' ? { ...(sheetOptions ?? {}), maxPanels: Math.max(1, config.panelVisionBatchSize) } : undefined
  const densityGroups =
    layout === 'sheet'
      ? sheetDensityGroups(
          rest.map((p) => {
            const fit = fitPanelImageSize((p.bboxX2 ?? 0) - (p.bboxX1 ?? 0), (p.bboxY2 ?? 0) - (p.bboxY1 ?? 0), config.panelMaxPx)
            return { label: `P${p.panelIndex}`, width: fit.width, height: fit.height }
          }),
          densityOptions,
        )
      : undefined
  const batches = planBatches(rest, config.panelVisionBatchSize, texts, densityGroups)
  // An agent harness answers with parallel workers (mcp/prompts.ts), so every batch is asked at once; nothing is
  // billed per request there. API runs keep the configured cap (rate limits).
  const concurrency = currentAgent() ? batches.length : config.visionConcurrency
  console.log(
    `[Vision Stage] image layout: ${layout}. ${panels.length} panels (${read.length} text-only, read by OCR), ${rest.length} in ${batches.length} batches, ${concurrency} at a time`,
  )
  let done = read.length
  ctx.onProgress?.(done, panels.length, `${done}/${panels.length} panels`)
  let labelOf = chapterFaceLabeller(ctx.chapterId)
  // Disputes are collected from the first pass only; the re-ask below must never keep a placeholder over a good answer.
  let disputes: FaceDispute[] | null = []
  let reasking = false
  const graph = createVisionGraph<Panel>({
    encode: (panel) => encodePanel(panel, (face) => labelOf(face), layout === 'sheet'),
    analyze: (items, isChapterOpen, texts) => analyzeBatch(llm, items, isChapterOpen, texts, disputes, layout, sheetOptions),
    persist: (facts) => {
      for (const pf of reasking ? facts.filter((f) => !f.extractionFailed) : facts) {
        visionResultsRepo.insertVisionResult({
          panelId: pf.panelDbId,
          model: llm.model,
          scene: pf.scene,
          continuity: pf.continuity,
          environment: pf.environment,
          characterDialogue: pf.characterDialogue,
          isMeaningful: pf.isMeaningful,
          extractionFailed: pf.extractionFailed,
          skipReason: pf.skipReason,
        })
      }
    },
    onBatchDone: (count) => {
      done += count
      ctx.onProgress?.(done, panels.length, `${done}/${panels.length} panels`)
    },
    onRetry: (count) => ctx.onProgress?.(done, panels.length, `retrying ${count} failed batch(es)`),
    logger: console,
    concurrency,
    signal: ctx.signal,
  })

  /** C3: vision's disputed tags -> faceCheck -> the batches that carry a retagged panel, asked once more. */
  async function reconcileNames(): Promise<void> {
    const found = disputes ?? []
    disputes = null
    if (found.length === 0) return
    console.log(`[Vision Stage] ${found.length} face disputes: ${found.map((d) => `panel ${d.panel} "${d.tag}" -> ${d.says}`).join('; ')}`)
    if (!hooks.reconcile) return
    const retagged = new Set(await hooks.reconcile(found))
    const redo = batchesToRedo(batches, retagged)
    if (redo.length === 0) return
    console.log(`[Vision Stage] ${retagged.size} panels retagged, asking ${redo.length} batches again`)
    labelOf = chapterFaceLabeller(ctx.chapterId)
    reasking = true
    try {
      await graph.run(redo)
    } catch (err) {
      ctx.signal.throwIfAborted()
      console.warn(`[Vision Stage] re-ask after retag failed, first answers kept: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  let failedPanels = 0
  try {
    // A chapter of nothing but text has no batch, and the graph's fan-out needs at least one.
    if (batches.length > 0) ({ failedPanels } = await graph.run(batches))
  } catch (err) {
    // LangGraph's own abort surfaces as "Abort"; rethrow our reason instead.
    ctx.signal.throwIfAborted()
    throw err
  }

  await reconcileNames()

  // A failed panel is not a gap, it is a LIE the narrator is handed: its facts
  // read "[Analysis Failed]", and narrate fills the silence by inventing or by
  // re-telling the panel before it. That is invisible at the end of the run —
  // the stage says done, the chapter is simply bad — so past a threshold this
  // fails loudly instead. Pointing the vision slot at a model that can't hold the
  // image+schema request is exactly the case this catches.
  const failedShare = failedPanels / panels.length
  console.log(
    `[Vision Stage] Completed vision stage for ${ctx.seriesSlug} #${ctx.chapterNumber} ` +
      `(${failedPanels}/${panels.length} panels failed extraction, model ${llm.model})`,
  )
  // `!(… <= …)` so an unknown count (NaN) fails too: ch22 (2026-10-28) passed with "undefined/88 failed".
  if (!(failedShare <= MAX_FAILED_PANEL_SHARE)) {
    throw new Error(
      `Vision failed on ${failedPanels} of ${panels.length} panels (${Math.round(failedShare * 100)}%) ` +
        `using "${llm.model}". Narrating from that would produce invented text — ` +
        'check the model can take images with a JSON schema, then re-run this stage.',
    )
  }
}
