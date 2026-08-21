import fsp from 'fs/promises'
import { config } from '~/core/config'
import { getOcrPool } from '~/ml/workerPool'
import { encodePanelImage, encodeCharacterFaceAsset } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import {
  PANEL_VISION_SYSTEM,
  PanelVisionBatchSchema,
  buildGenreHint,
  buildBatchPrompt,
  type BatchInfoItem,
} from './panelVision'
import { formatPanelSnapshot, type PanelFactsLike } from '~/features/narration/prompts/continuity'
import { panelCropFile } from '~/shared/media/panelImage'
import { resolvePath } from '~/shared/storage'
import type { Line } from '@gutenye/ocr-node'
import * as seriesRepo from '~/shared/db/repository/series'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as charactersRepo from '~/shared/db/repository/characters'
import * as charRefsRepo from '~/shared/db/repository/characterReferences'
import * as ocrResultsRepo from '~/shared/db/repository/ocrResults'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import type { StageRunContext } from '~/pipeline/types'

interface VisionFacts extends PanelFactsLike {
  panelDbId: number
  isMeaningful: boolean
  extractionFailed: boolean
  skipReason: string | null
}

async function runOcr(
  imagePath: string,
): Promise<{ text: string; confidence: number | null; boxesJson: string | null }> {
  const lines: Line[] = await getOcrPool().run(imagePath)
  const nonEmpty = lines.filter((l) => l.text.trim())
  const text = nonEmpty.map((l) => l.text.trim()).join('\n')
  const confidence =
    nonEmpty.length > 0 ? nonEmpty.reduce((sum, l) => sum + l.mean, 0) / nonEmpty.length : null
  const boxesJson = lines.length > 0 ? JSON.stringify(lines.map((l) => l.box)) : null
  return { text, confidence, boxesJson }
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

  const characterRows = charactersRepo.listCharactersBySeries(ctx.seriesSlug)
  const characters: { name: string; description: string; dataUrl: string | null }[] = []
  for (const c of characterRows) {
    const ref = charRefsRepo.getPrimaryReference(c.id)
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
      // Cut from the raw image for this panel only, and drop it as soon as OCR
      // and the vision encode are done — the crop is never worth keeping.
      const imagePath = await panelCropFile(panel)
      if (!imagePath) {
        console.warn(`[Vision Stage] Could not crop panel #${panel.panelIndex} from the raw image`)
        writeVisionResult(placeholderFacts(panel.id, panel.panelIndex, 'Image file not found'))
        continue
      }

      try {
        console.log(`[Vision Stage] Running OCR on panel #${panel.panelIndex}...`)
        const ocr = await runOcr(imagePath)
        if (ocr.text) {
          console.log(`[Vision Stage] OCR Panel #${panel.panelIndex} extracted text: "${ocr.text.replace(/\n/g, ' ')}"`)
        } else {
          console.log(`[Vision Stage] OCR Panel #${panel.panelIndex}: no text found`)
        }

        ocrResultsRepo.insertOcrResult({
          panelId: panel.id,
          text: ocr.text,
          confidence: ocr.confidence,
          boxesJson: ocr.boxesJson,
        })

        const encoded = await encodePanelImage(imagePath, config.panelMaxPx)
        batchInfo.push({
          panelDbId: panel.id,
          panelId: panel.panelIndex,
          ocrText: ocr.text,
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
    const batchPrompt = buildBatchPrompt(batchInfo, prevSnapshots.join('\n'), genreHint, isChapterOpen)

    let facts: VisionFacts[]
    try {
      console.log(`[Vision Stage] Sending Gemini Vision request for ${batchInfo.length} panels...`)
      const userText = `${charBlockText}\n\n${batchPrompt}`
      const contentParts: ContentPart[] = [{ type: 'text', text: `${PANEL_VISION_SYSTEM}\n\n${userText}` }]
      for (const c of characters) {
        if (c.dataUrl) contentParts.push({ type: 'image_url', image_url: { url: c.dataUrl } })
      }
      for (const info of batchInfo) {
        if (info.dataUrl) contentParts.push({ type: 'image_url', image_url: { url: info.dataUrl } })
      }

      const result = await llm.generateParsedWithContent(contentParts, PanelVisionBatchSchema)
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
