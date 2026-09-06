import fsp from 'fs/promises'
import { config } from '~/core/config'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import { PANEL_VISION_SYSTEM, PanelVisionBatchSchema, buildBatchParts, type BatchInfoItem, type PanelVisionOut } from './panelVision'
import { formatPanelSnapshot, type VisionPanelFacts } from '~/features/narration/prompts/continuity'
import { panelCropFile } from '~/shared/media/panelImage'
import { panelFacesToTags } from '~/shared/media/panelAnnotate'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import type { Panel } from '~/shared/db/schema'
import type { StageRunContext } from '~/pipeline/types'

interface VisionFacts extends VisionPanelFacts {
  panelDbId: number
}

/** Above this share of unusable panels the chapter is not worth narrating. */
const MAX_FAILED_PANEL_SHARE = 0.25

function placeholderFacts(panelDbId: number, panelIndex: number, reason: string): VisionFacts {
  return {
    panelDbId,
    panelId: panelIndex,
    scene: '[Analysis Failed]',
    continuity: '',
    environment: '',
    characterDialogue: '',
    isMeaningful: false,
    extractionFailed: true,
    skipReason: reason,
  }
}

/** Crop, tag with castId's named faces, and encode one panel for the batch. Null on crop failure. */
async function encodePanelForBatch(panel: Panel): Promise<(BatchInfoItem & { panelDbId: number }) | null> {
  const imagePath = await panelCropFile(panel)
  if (!imagePath) return null

  try {
    const faceTags = panelFacesToTags(panel, panelFacesRepo.listByPanel(panel.id))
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

function toVisionFacts(info: BatchInfoItem & { panelDbId: number }, out: PanelVisionOut): VisionFacts {
  return {
    panelDbId: info.panelDbId,
    panelId: info.panelId,
    scene: out.scene ?? '',
    continuity: out.continuity ?? '',
    environment: out.environment ?? '',
    characterDialogue: out.character_dialogue ?? '',
    isMeaningful: out.is_meaningful ?? true,
    extractionFailed: false,
    skipReason: out.skip_reason ?? null,
  }
}

/** One vision call for one batch. Never throws — a failed batch degrades to placeholder facts. */
async function analyzeBatch(
  llm: LLMService,
  batchInfo: (BatchInfoItem & { panelDbId: number })[],
  previousContext: string,
  isChapterOpen: boolean,
): Promise<VisionFacts[]> {
  try {
    console.log(`[Vision Stage] Sending Vision request for ${batchInfo.length} panels...`)
    const contentParts: ContentPart[] = [
      { type: 'text', text: PANEL_VISION_SYSTEM },
      ...buildBatchParts(batchInfo, previousContext, isChapterOpen),
    ]

    // Require the WHOLE batch back — a schema-valid `{"panels": []}` or a
    // 1-of-8 repair both look like success otherwise, and the rest silently
    // become placeholders without ever really trying.
    const result = await llm.generateParsedWithContent(contentParts, PanelVisionBatchSchema, {
      accept: (value) => (value.panels?.length ?? 0) >= batchInfo.length,
    })
    console.log(`[Vision Stage] Received Vision response for ${result.panels.length} panels`)

    const parsed = new Map(result.panels.map((p) => [p.panel_id, p]))
    return batchInfo.map((info) => {
      const out = parsed.get(info.panelId)
      return out
        ? toVisionFacts(info, out)
        : placeholderFacts(info.panelDbId, info.panelId, 'LLM omitted panel')
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[Vision Stage] Vision LLM request failed: ${message}`)
    return batchInfo.map((info) => placeholderFacts(info.panelDbId, info.panelId, message))
  }
}

function writeVisionResult(pf: VisionFacts): void {
  visionResultsRepo.insertVisionResult({
    panelId: pf.panelDbId,
    model: config.geminiVisionModel,
    scene: pf.scene,
    continuity: pf.continuity,
    environment: pf.environment,
    characterDialogue: pf.characterDialogue,
    isMeaningful: pf.isMeaningful,
    extractionFailed: pf.extractionFailed,
    skipReason: pf.skipReason,
  })
}

export async function visionStage(ctx: StageRunContext): Promise<void> {
  console.log(`[Vision Stage] Starting vision processing for ${ctx.seriesSlug} #${ctx.chapterNumber}`)
  const panels = panelsRepo.listPanelsByChapter(ctx.chapterId).sort((a, b) => a.panelIndex - b.panelIndex)
  if (panels.length === 0) {
    console.log(`[Vision Stage] No panels found for chapter #${ctx.chapterNumber}`)
    return
  }

  console.log(`[Vision Stage] Found ${panels.length} panels to analyze`)
  ctx.onProgress?.(0, panels.length, `0/${panels.length} panels`)

  const llm = new LLMService({ model: config.geminiVisionModel, signal: ctx.signal, label: 'vision' })

  const batchSize = config.panelVisionBatchSize
  let prevSnapshots: string[] = []
  let failedPanels = 0

  for (let i = 0; i < panels.length; i += batchSize) {
    if (ctx.signal.aborted) throw new Error('cancelled')
    const batch = panels.slice(i, i + batchSize)
    const batchNo = Math.floor(i / batchSize) + 1
    console.log(
      `[Vision Stage] Processing batch ${batchNo}/${Math.ceil(panels.length / batchSize)} ` +
        `(panels ${batch[0].panelIndex} to ${batch[batch.length - 1].panelIndex})`,
    )

    const batchInfo: (BatchInfoItem & { panelDbId: number })[] = []
    for (const panel of batch) {
      const info = await encodePanelForBatch(panel)
      if (info) {
        batchInfo.push(info)
        continue
      }
      console.warn(`[Vision Stage] Could not crop panel #${panel.panelIndex} from the raw image`)
      writeVisionResult(placeholderFacts(panel.id, panel.panelIndex, 'Image file not found'))
    }
    batchInfo.sort((a, b) => a.panelId - b.panelId)
    if (batchInfo.length === 0) continue

    const facts = await analyzeBatch(
      llm,
      batchInfo,
      prevSnapshots.join('\n'),
      batchInfo[0].panelId === 1,
    )
    for (const pf of facts) {
      writeVisionResult(pf)
      if (pf.extractionFailed) failedPanels++
    }

    // Rolling context for the next batch: one snapshot per panel, one batch deep.
    prevSnapshots = [...prevSnapshots, ...facts.map(formatPanelSnapshot)].slice(-batchSize)

    const processedCount = Math.min(i + batchSize, panels.length)
    ctx.onProgress?.(processedCount, panels.length, `${processedCount}/${panels.length} panels`)
  }

  // A failed panel is not a gap, it is a LIE the narrator is handed: its facts
  // read "[Analysis Failed]", and narrate fills the silence by inventing or by
  // re-telling the panel before it. That is invisible at the end of the run —
  // the stage says done, the chapter is simply bad — so past a threshold this
  // fails loudly instead. Swapping VISION_MODEL for one that can't hold the
  // image+schema request is exactly the case this catches.
  const failedShare = failedPanels / panels.length
  console.log(
    `[Vision Stage] Completed vision stage for ${ctx.seriesSlug} #${ctx.chapterNumber} ` +
      `(${failedPanels}/${panels.length} panels failed extraction, model ${config.geminiVisionModel})`,
  )
  if (failedShare > MAX_FAILED_PANEL_SHARE) {
    throw new Error(
      `Vision failed on ${failedPanels} of ${panels.length} panels (${Math.round(failedShare * 100)}%) ` +
        `using "${config.geminiVisionModel}". Narrating from that would produce invented text — ` +
        'check the model can take images with a JSON schema, then re-run this stage.',
    )
  }
}
