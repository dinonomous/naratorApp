import fsp from 'fs/promises'
import { config } from '~/core/config'
import { encodePanelImage, encodeCharacterFaceAsset } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import {
  PANEL_VISION_SYSTEM,
  PanelVisionBatchSchema,
  buildGenreHint,
  buildBatchParts,
  buildFaceRefParts,
  type BatchInfoItem,
} from './panelVision'
import { formatPanelSnapshot, type PanelFactsLike } from '~/features/narration/prompts/continuity'
import { panelCropFile } from '~/shared/media/panelImage'
import { resolvePath } from '~/shared/storage'
import * as seriesRepo from '~/shared/db/repository/series'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import type { StageRunContext } from '~/pipeline/types'

interface VisionFacts extends PanelFactsLike {
  panelDbId: number
  isMeaningful: boolean
  extractionFailed: boolean
  skipReason: string | null
}

function characterBlock(characters: { name: string; description: string; hasFace: boolean }[]): string {
  if (characters.length === 0) {
    return 'Character Reference Library: (empty — use neutral labels until cast is provided manually.)'
  }
  const lines = [
    'Character Reference Library (read-only — match faces to these names when confident)',
    '(face images for characters with a stored face are attached next, in this order):',
  ]
  for (const c of characters) {
    const faceNote = c.hasFace ? ' [face attached]' : ' [no face image]'
    lines.push(`- ${c.name}${faceNote}: ${c.description || 'no description yet'}`)
  }
  return lines.join('\n')
}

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
  const series = seriesRepo.getSeries(ctx.seriesSlug)
  const genreHint = buildGenreHint(
    series
      ? { genre: series.genre, defaultTone: series.defaultTone, narratorMode: series.narratorMode }
      : null,
  )

  const panels = panelsRepo.listPanelsByChapter(ctx.chapterId).sort((a, b) => a.panelIndex - b.panelIndex)
  if (panels.length === 0) {
    console.log(`[Vision Stage] No panels found for chapter #${ctx.chapterNumber}`)
    return
  }

  console.log(`[Vision Stage] Found ${panels.length} panels to analyze`)
  ctx.onProgress?.(0, panels.length, `0/${panels.length} panels`)

  const characterRows = castRepo.listCastMembersBySeries(ctx.seriesSlug)
  const characters: { name: string; description: string; dataUrl: string | null }[] = []
  for (const c of characterRows) {
    const ref = castRepo.getPrimaryRef(c.id)
    const refPath = ref ? resolvePath(ref.assetId) : null
    const dataUrl = refPath ? await encodeCharacterFaceAsset(refPath) : null
    characters.push({ name: c.name, description: c.description, dataUrl })
  }
  const charBlockText = characterBlock(characters.map((c) => ({ ...c, hasFace: !!c.dataUrl })))

  const llm = new LLMService({ model: config.geminiVisionModel, signal: ctx.signal, label: 'vision' })

  const batchSize = config.panelVisionBatchSize
  const lookback = batchSize
  let prevSnapshots: string[] = []

  for (let i = 0; i < panels.length; i += batchSize) {
    if (ctx.signal.aborted) throw new Error('cancelled')
    const batch = panels.slice(i, i + batchSize)

    console.log(`[Vision Stage] Processing batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(panels.length / batchSize)} (panels ${batch[0].panelIndex} to ${batch[batch.length - 1].panelIndex})`)

    const batchInfo: (BatchInfoItem & { panelDbId: number })[] = []

    for (const panel of batch) {
      // Cut from the raw image for this panel only, and drop it as soon as the
      // vision encode is done — the crop is never worth keeping.
      const imagePath = await panelCropFile(panel)
      if (!imagePath) {
        console.warn(`[Vision Stage] Could not crop panel #${panel.panelIndex} from the raw image`)
        writeVisionResult(placeholderFacts(panel.id, panel.panelIndex, 'Image file not found'))
        continue
      }

      try {
        // Only faces the castId stage actually NAMED are drawn. An abstention is
        // the system saying it doesn't know; burning its rejected guess in would
        // hand the model a guess as a fact, which is precisely the failure the
        // gap rule exists to prevent.
        const bboxW = (panel.bboxX2 ?? 0) - (panel.bboxX1 ?? 0)
        const bboxH = (panel.bboxY2 ?? 0) - (panel.bboxY1 ?? 0)
        const faceTags =
          bboxW > 0 && bboxH > 0
            ? panelFacesRepo
                .listByPanel(panel.id)
                .filter((f) => f.name)
                .map((f) => ({
                  x1: f.x1 / bboxW,
                  y1: f.y1 / bboxH,
                  x2: f.x2 / bboxW,
                  y2: f.y2 / bboxH,
                  label: f.name as string,
                }))
            : []
        const encoded = await encodePanelImage(imagePath, config.panelMaxPx, faceTags)
        batchInfo.push({
          panelDbId: panel.id,
          panelId: panel.panelIndex,
          sentWidth: encoded?.sentWidth ?? 0,
          sentHeight: encoded?.sentHeight ?? 0,
          dataUrl: encoded?.dataUrl ?? null,
        })
      } finally {
        await fsp.rm(imagePath, { force: true }).catch(() => {})
      }
    }
    batchInfo.sort((a, b) => a.panelId - b.panelId)

    if (batchInfo.length === 0) continue

    const isChapterOpen = batchInfo[0].panelId === 1

    let facts: VisionFacts[]
    try {
      console.log(`[Vision Stage] Sending Vision request for ${batchInfo.length} panels...`)
      // Order matters and is the point: system + cast list, then the FENCED
      // reference faces, then each panel image directly behind its own label.
      // See buildBatchParts — a flat text blob followed by a run of images left
      // the panel<->image mapping positional, and most models mis-resolve it.
      const contentParts: ContentPart[] = [
        { type: 'text', text: `${PANEL_VISION_SYSTEM}\n\n${charBlockText}` },
        ...buildFaceRefParts(
          characters.flatMap((c) => (c.dataUrl ? [{ name: c.name, dataUrl: c.dataUrl }] : [])),
        ),
        ...buildBatchParts(batchInfo, prevSnapshots.join('\n'), genreHint, isChapterOpen),
      ]

      // Require the WHOLE batch back, not merely a non-empty answer.
      //
      // Two failures this catches, both seen in real runs: a schema-valid
      // `{"panels": []}` (a host that returns nothing but satisfies the schema),
      // and a repair that answers with 1 of 8 panels. Accepting either reports
      // success, so the remaining panels silently become placeholder facts and
      // the fallback that would have produced them never runs. Any panel still
      // genuinely missing after the retries is filled in below — this only
      // ensures a real attempt happens first.
      const result = await llm.generateParsedWithContent(contentParts, PanelVisionBatchSchema, {
        accept: (value) => (value.panels?.length ?? 0) >= batchInfo.length,
      })
      if (!result.panels || result.panels.length === 0) throw new Error('empty vision response')

      console.log(`[Vision Stage] Received Vision response for ${result.panels.length} panels`)
      const parsed = new Map(result.panels.map((p) => [p.panel_id, p]))
      facts = batchInfo.map((info) => {
        const out = parsed.get(info.panelId)
        if (!out) return placeholderFacts(info.panelDbId, info.panelId, 'LLM omitted panel')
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
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[Vision Stage] Vision LLM request failed: ${message}`)
      facts = batchInfo.map((info) => placeholderFacts(info.panelDbId, info.panelId, message))
    }

    for (const pf of facts) {
      writeVisionResult(pf)
      prevSnapshots.push(formatPanelSnapshot(pf))
      prevSnapshots = prevSnapshots.slice(-lookback)
    }

    const processedCount = Math.min(i + batchSize, panels.length)
    ctx.onProgress?.(processedCount, panels.length, `${processedCount}/${panels.length} panels`)
  }

  console.log(`[Vision Stage] Completed vision stage for ${ctx.seriesSlug} #${ctx.chapterNumber}`)
}
