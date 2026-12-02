import fsp from 'fs/promises'
import { config } from '~/core/config'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import { currentAgent } from '~/shared/llm/agentQueue'
import { PANEL_VISION_SYSTEM, PanelVisionBatchSchema, buildBatchParts, type PanelVisionOut, type TextLine } from './panelVision'
import { createVisionGraph, placeholderFacts, planBatches, type EncodedPanel, type VisionFacts } from './graph'
import { panelCropFile } from '~/shared/media/panelImage'
import { readTextOnlyPanels } from './textOnly'
import { panelFacesToTags } from '~/shared/media/panelAnnotate'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import { groupLabels } from '~/features/narration/tags'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { TEXT_ONLY_MODEL } from '~/shared/db/repository/visionResults'
import type { Panel } from '~/shared/db/schema'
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

/** Crop, tag with castId's faces (names, or `#N` labels), and encode one panel. Null on crop failure. */
async function encodePanel(panel: Panel, labelOf: ReturnType<typeof chapterFaceLabeller>): Promise<EncodedPanel | null> {
  const imagePath = await panelCropFile(panel)
  if (!imagePath) return null

  try {
    const faces = panelFacesRepo.listByPanel(panel.id).map((f) => ({ ...f, name: labelOf(f) }))
    const faceTags = panelFacesToTags(panel, faces)
    const encoded = await encodePanelImage(imagePath, config.panelMaxPx, faceTags)
    return {
      panelDbId: panel.id,
      panelId: panel.panelIndex,
      sentWidth: encoded?.sentWidth ?? 0,
      sentHeight: encoded?.sentHeight ?? 0,
      dataUrl: encoded?.dataUrl ?? null,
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

/** One vision call for one batch. Throws when the batch fails outright; the graph decides what that costs. */
async function analyzeBatch(
  llm: LLMService,
  items: EncodedPanel[],
  context: EncodedPanel | null,
  isChapterOpen: boolean,
  texts: TextLine[],
): Promise<VisionFacts[]> {
  const contentParts: ContentPart[] = buildBatchParts(items, context, isChapterOpen, texts)

  // Require every panel of the batch back BY ID. A count check is not enough
  // once a CONTEXT panel rides along: an entry for it plus a dropped real panel
  // would pass. A schema-valid `{"panels": []}` fails here too.
  const expected = items.map((i) => i.panelId)
  const result = await llm.generateParsedWithContent(contentParts, PanelVisionBatchSchema, {
    accept: (value) => expected.every((id) => value.panels?.some((p) => p.panel_id === id)),
    system: PANEL_VISION_SYSTEM,
  })

  const parsed = new Map(result.panels.map((p) => [p.panel_id, p]))
  return items.map((info) => {
    const out = parsed.get(info.panelId)
    return out ? toVisionFacts(info, out) : placeholderFacts(info.panelDbId, info.panelId, 'LLM omitted panel')
  })
}

export async function visionStage(ctx: StageRunContext): Promise<void> {
  console.log(`[Vision Stage] Starting vision processing for ${ctx.seriesSlug} #${ctx.chapterNumber}`)
  const panels = panelsRepo.listPanelsByChapter(ctx.chapterId).sort((a, b) => a.panelIndex - b.panelIndex)
  if (panels.length === 0) {
    console.log(`[Vision Stage] No panels found for chapter #${ctx.chapterNumber}`)
    return
  }

  // Before the first paid call, like every model a flow needs: an unset slot must fail here, not after the OCR pass.
  const llm = new LLMService({ slot: 'vision', signal: ctx.signal })
  ctx.onProgress?.(0, panels.length, `0/${panels.length} panels`)

  // Lone bubbles and caption cards are read locally; the vision model's batches (and each batch's
  // context image) are planned over what is left, so it goes straight to the next drawn panel.
  const { read, rest } = await readTextOnlyPanels(panels, ctx.signal)
  for (const pf of read) {
    const { panelDbId, panelId: _index, ...row } = pf
    visionResultsRepo.insertVisionResult({ panelId: panelDbId, model: TEXT_ONLY_MODEL, ...row })
  }

  // The OCR lines also go into the batches as text, in their place in the sequence: they explain the art around them.
  const texts = read.map((pf) => ({ panelId: pf.panelId, text: pf.characterDialogue ?? '' }))
  const batches = planBatches(rest, config.panelVisionBatchSize, texts)
  // An agent harness answers with parallel workers (mcp/prompts.ts), so every batch is asked at once; nothing is
  // billed per request there. API runs keep the configured cap (rate limits).
  const concurrency = currentAgent() ? batches.length : config.visionConcurrency
  console.log(
    `[Vision Stage] ${panels.length} panels (${read.length} text-only, read by OCR), ${rest.length} in ${batches.length} batches, ${concurrency} at a time`,
  )
  let done = read.length
  ctx.onProgress?.(done, panels.length, `${done}/${panels.length} panels`)
  const labelOf = chapterFaceLabeller(ctx.chapterId)
  const graph = createVisionGraph<Panel>({
    encode: (panel) => encodePanel(panel, labelOf),
    analyze: (items, context, isChapterOpen, texts) => analyzeBatch(llm, items, context, isChapterOpen, texts),
    persist: (facts) => {
      for (const pf of facts) {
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

  let failedPanels = 0
  try {
    // A chapter of nothing but text has no batch, and the graph's fan-out needs at least one.
    if (batches.length > 0) ({ failedPanels } = await graph.run(batches))
  } catch (err) {
    // LangGraph's own abort surfaces as "Abort"; rethrow our reason instead.
    ctx.signal.throwIfAborted()
    throw err
  }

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
