import fsp from 'fs/promises'
import { config, thumbnailConfig } from '../../config'
import * as artifactsRepo from '../../db/repository/artifacts'
import * as chaptersRepo from '../../db/repository/chapters'
import * as charactersRepo from '../../db/repository/characters'
import * as narrationResultsRepo from '../../db/repository/narrationResults'
import * as panelsRepo from '../../db/repository/panels'
import * as seriesRepo from '../../db/repository/series'
import * as storyStateRepo from '../../db/repository/storyState'
import * as visionResultsRepo from '../../db/repository/visionResults'
import { describeCharacterAppearance, pickReferencePanel, type ThumbnailPanelRef } from '../../llm/characterRef'
import { LLMService } from '../../llm/llmService'
import {
  COMPOSE_INSTRUCTIONS_V2,
  VisualPromptOutputV2Schema,
  buildContextFromRaw,
  contentFingerprint,
  finalizePrompt,
  stableSeedFromSlug,
  type OverlayCopy,
  type ThumbnailContext,
  type ThumbnailPanelFacts,
  type VisualPromptOutputV2,
} from '../../llm/prompts/thumbnail'
import { tmpFile } from '../../storage'
import { replaceAsset } from '../../storage/lifecycle'
import { panelCropFile } from '../../media/panelImage'
import { fetchThumbnailImageBytes } from '../../media/pollinationsClient'
import { applyOverlay } from '../../media/thumbnailOverlay'

/**
 * Ported from `app/thumbnail/runner.py::run` — context → character ref →
 * LLM prompt → Pollinations image → overlay → storage. Not part of
 * `STAGE_ORDER`/`runChapterPipeline`: like Python's thumbnail CLI/job route,
 * this is a standalone, series-level, on-demand action, only needing
 * `series` + `character_references` (not gated on chunk/vision/narration/
 * tts/video having run for the *current* chapter, only that *some* chapter
 * has panels).
 */

function combinedPanelFacts(
  chapterId: number,
): { forPrompt: ThumbnailPanelFacts[]; forRef: ThumbnailPanelRef[] } {
  const panels = panelsRepo.listPanelsByChapter(chapterId).sort((a, b) => a.panelIndex - b.panelIndex)
  const forPrompt: ThumbnailPanelFacts[] = []
  const forRef: ThumbnailPanelRef[] = []

  for (const panel of panels) {
    const vision = visionResultsRepo.getLatestVisionResult(panel.id)
    const narration = narrationResultsRepo.getLatestNarrationResult(panel.id)
    const scene = vision ? (vision.scene ?? '') : null

    forPrompt.push({
      panelIndex: panel.panelIndex,
      scene,
      environment: vision?.environment ?? '',
      characterDialogue: vision?.characterDialogue ?? '',
      emotion: narration?.emotion ?? 'neutral',
    })
    forRef.push({
      panelId: panel.id,
      scene,
      characterDialogue: vision?.characterDialogue ?? '',
      isMeaningful: vision?.isMeaningful ?? true,
      extractionFailed: vision?.extractionFailed ?? false,
    })
  }

  return { forPrompt, forRef }
}

function latestChapterNumberWithPanels(seriesSlug: string): number | null {
  const chapters = chaptersRepo.listChaptersBySeries(seriesSlug).filter((c) => c.panelCount > 0)
  if (chapters.length === 0) return null
  return Math.max(...chapters.map((c) => c.chapterNumber))
}

interface ChapterContext {
  chapter: number
  forPrompt: ThumbnailPanelFacts[]
  forRef: ThumbnailPanelRef[]
}

/** Ported from `load_chapter_context` — panels + chapter number for the most recent chapter with panels. */
function loadChapterContext(seriesSlug: string): ChapterContext {
  const chapterNumber = latestChapterNumberWithPanels(seriesSlug)
  if (chapterNumber === null) {
    throw new Error(
      `No chapters with panels for series '${seriesSlug}'. Run the video pipeline at least once.`,
    )
  }
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`Chapter ${chapterNumber} not found for series '${seriesSlug}'`)
  const { forPrompt, forRef } = combinedPanelFacts(chapter.id)
  return { chapter: chapterNumber, forPrompt, forRef }
}

function buildContext(seriesSlug: string): ThumbnailContext {
  const chapterContext = loadChapterContext(seriesSlug)
  const series = seriesRepo.getSeries(seriesSlug)
  const characters = charactersRepo.listCharactersBySeries(seriesSlug)
  const rolling = storyStateRepo.getStoryState(seriesSlug).totalSummary
  return buildContextFromRaw(
    seriesSlug,
    chapterContext.chapter,
    chapterContext.forPrompt,
    series,
    characters,
    rolling,
    thumbnailConfig.topPanelFacts,
  )
}

async function composeVisualPrompt(ctx: ThumbnailContext, signal?: AbortSignal): Promise<VisualPromptOutputV2> {
  const llm = new LLMService({ model: config.geminiNarrationModel, signal, label: 'thumbnail' })
  const user = `${COMPOSE_INSTRUCTIONS_V2}\n\n--- CONTEXT ---\n\n${ctx.contextText}`
  const result = await llm.generateParsed(user, VisualPromptOutputV2Schema)
  // zod's `.default()` makes these optional on the *input* type `z.infer` reflects
  // (defaults apply during parsing, output is still typed as possibly-undefined) —
  // same known gap as vision.ts's PanelVisionOutSchema handling.
  return {
    style: result.style,
    visual_prompt: result.visual_prompt,
    negative_hints: result.negative_hints ?? '',
    overlay_copy: result.overlay_copy ?? {},
    style_reason: result.style_reason ?? '',
  }
}

export interface GenerateThumbnailOptions {
  force?: boolean
  promptOverride?: string
  model?: string
  seed?: number
  width?: number
  height?: number
  signal?: AbortSignal
}

export interface GenerateThumbnailResult {
  skipped: boolean
  assetId?: string
  style: string
  overlayCopy: OverlayCopy
  message: string
}

export async function generateThumbnail(
  seriesSlug: string,
  options: GenerateThumbnailOptions = {},
): Promise<GenerateThumbnailResult> {
  const model = (options.model || thumbnailConfig.imageModel).trim()
  const width = options.width ?? thumbnailConfig.width
  const height = options.height ?? thumbnailConfig.height
  const seed = options.seed ?? stableSeedFromSlug(seriesSlug)

  const ctx = buildContext(seriesSlug)

  // Character appearance via Gemini vision — skipped silently on any failure,
  // matching Python (a missing/failed appearance hint just means a slightly
  // less-grounded prompt, not a failed thumbnail).
  let appearance = ''
  if (!options.promptOverride) {
    try {
      const chapterContext = loadChapterContext(seriesSlug)
      const characters = charactersRepo.listCharactersBySeries(seriesSlug)
      const refPanelId = pickReferencePanel(chapterContext.forRef, characters)
      const refPanel = refPanelId ? panelsRepo.getPanel(refPanelId) : undefined
      // One live crop, for the one panel actually sent to the vision model.
      const refPath = refPanel ? await panelCropFile(refPanel) : null
      if (refPath) {
        try {
          appearance = await describeCharacterAppearance(refPath, characters, options.signal)
        } finally {
          await fsp.rm(refPath, { force: true }).catch(() => {})
        }
        if (appearance) {
          ctx.contextText += `\nCharacter look (reference panel): ${appearance}`
        }
      }
    } catch (err) {
      console.warn(`[thumbnail] Character ref step skipped: ${err}`)
    }
  }

  const fingerprint = contentFingerprint({
    contextText: ctx.contextText,
    styleSuffix: thumbnailConfig.styleSuffix,
    model,
    seed,
    width,
    height,
    appearance,
  })

  const series = seriesRepo.getSeries(seriesSlug)
  if (!options.force && series?.thumbnailFingerprint === fingerprint && series.thumbnailAssetId) {
    return {
      skipped: true,
      assetId: series.thumbnailAssetId,
      style: '(unchanged)',
      overlayCopy: {},
      message: 'Thumbnail up to date (context unchanged). Pass force to regenerate.',
    }
  }

  let styleStr: string
  let overlayCopy: OverlayCopy
  let finalPromptInput: { visualPrompt: string; negativeHints?: string; style?: VisualPromptOutputV2['style'] } | string

  if (options.promptOverride) {
    finalPromptInput = options.promptOverride
    styleStr = '(override)'
    overlayCopy = {}
  } else {
    const composed = await composeVisualPrompt(ctx, options.signal)
    finalPromptInput = {
      visualPrompt: composed.visual_prompt,
      negativeHints: composed.negative_hints,
      style: composed.style,
    }
    styleStr = composed.style
    overlayCopy = composed.overlay_copy || {}
  }

  const finalPrompt = finalizePrompt(
    finalPromptInput,
    thumbnailConfig.styleSuffix,
    appearance,
    thumbnailConfig.maxUrlChars,
  )

  let imageBytes = await fetchThumbnailImageBytes(finalPrompt, { model, width, height, seed })

  if (Object.values(overlayCopy).some((v) => v)) {
    try {
      imageBytes = await applyOverlay(imageBytes, styleStr, overlayCopy)
    } catch (err) {
      console.warn(`[thumbnail] Overlay compositing skipped: ${err}`)
    }
  }

  const tmpPath = tmpFile('.png')
  await fsp.writeFile(tmpPath, imageBytes)

  try {
    const oldAssetId = series?.thumbnailAssetId
    await replaceAsset(oldAssetId, tmpPath, (newAssetId) => {
      artifactsRepo.deleteByEntityAndRole('series', seriesSlug, 'thumbnail')
      artifactsRepo.recordThumbnail(seriesSlug, newAssetId)
      seriesRepo.updateSeries(seriesSlug, { thumbnailFingerprint: fingerprint })
    })
  } finally {
    await fsp.rm(tmpPath, { force: true })
  }

  const updated = seriesRepo.getSeries(seriesSlug)
  return {
    skipped: false,
    assetId: updated?.thumbnailAssetId ?? undefined,
    style: styleStr,
    overlayCopy,
    message: 'Thumbnail generated.',
  }
}
