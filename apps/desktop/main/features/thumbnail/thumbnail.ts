import sharp from 'sharp'
import { EventEmitter } from 'events'
import fsp from 'fs/promises'
import { thumbnailConfig } from '~/core/config'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { resolvePath } from '~/shared/storage'
import { LLMService } from '~/shared/llm/llmService'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { getApiKey, getModelChoice } from '~/shared/settings'
import log from '~/core/logger'
import { panelCropFile } from '~/shared/media/panelImage'
import { createThumbnailGraph, type SpanChapter, type ThumbnailGraphResult } from './graph'
import { generateImage } from './openrouterImage'
import { buildImageEditPrompt, parsePanelRef, type ChapterSummaryText, type ThumbnailPanelFacts } from './prompts'
import type { ThumbnailEvent, ThumbnailProgress } from './steps'
import type { Panel } from '~/shared/db/schema'

/**
 * One generator, two entry points: a chapter range passes its member chapter
 * ids, the series-level card passes its latest chapter. Standalone and
 * on-demand — deliberately NOT in `STAGE_ORDER`/`runChapterPipeline`.
 *
 * The steps themselves live in graph.ts. This file is the wiring: it resolves
 * the models, and hands the graph the DB reads, crops and image call it needs,
 * so the graph stays free of electron and runs under plain node in checks.
 *
 * Every step reads the CALLER'S chapters only. That is the whole point: the
 * old version always built from the series' latest chapter, so every range of
 * a series got the same picture with a different badge stamped on it.
 */

/** Narration + vision for one chapter, joined on panelIndex. */
function chapterPanelFacts(chapterId: number, chapterNumber: number): ThumbnailPanelFacts[] {
  const vision = new Map(visionResultsRepo.listLatestVisionResultsByChapter(chapterId).map((v) => [v.panelIndex, v]))
  const narration = new Map(
    narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId, DEFAULT_LANGUAGE).map((n) => [n.panelIndex, n]),
  )

  const indexes = [...new Set([...vision.keys(), ...narration.keys()])].sort((a, b) => a - b)
  return indexes.map((panelIndex) => {
    const v = vision.get(panelIndex)
    const n = narration.get(panelIndex)
    return {
      chapterNumber,
      panelIndex,
      scene: v?.scene ?? null,
      environment: v?.environment ?? '',
      narration: n?.text ?? '',
      emotion: n?.emotion ?? '',
    }
  })
}

/** The narration stage's stored story summaries for these chapters, in one query. */
export function storySummaries(seriesSlug: string, chapters: SpanChapter[]): ChapterSummaryText[] {
  const numbers = chapters.map((c) => c.chapterNumber)
  const wanted = new Set(numbers)
  return chapterSummariesRepo
    .listLatestBySeries(seriesSlug, chapterSummariesRepo.STORY_SUMMARY, Math.min(...numbers), Math.max(...numbers))
    .filter((s) => wanted.has(s.chapterNumber))
}

/** Resolves the refs the hook pick returned back to real panel rows, in its order. */
function resolveRefPanels(refs: string[], chapters: SpanChapter[], limit: number): Panel[] {
  const panelsByChapter = new Map(chapters.map((c) => [c.chapterNumber, panelsRepo.listPanelsByChapter(c.id)]))
  const out: Panel[] = []
  const seen = new Set<number>()
  // Single-chapter spans (every series-level generate) get bare indexes accepted.
  const soleChapter = chapters.length === 1 ? chapters[0].chapterNumber : null

  for (const ref of refs) {
    const parsed = parsePanelRef(ref, soleChapter)
    if (!parsed) continue
    const panel = panelsByChapter.get(parsed.chapterNumber)?.find((p) => p.panelIndex === parsed.panelIndex)
    if (!panel || seen.has(panel.id)) continue
    seen.add(panel.id)
    out.push(panel)
    if (out.length >= limit) break
  }
  return out
}

/** Reference panels, cut live from the chapter raw image — no stored asset, no file left behind. */
async function refImages(refs: string[], chapters: SpanChapter[], limit: number) {
  let panels = resolveRefPanels(refs, chapters, limit)
  if (panels.length === 0 && chapters.length > 0) {
    // The pick named nothing resolvable. A middle panel of the last chapter is
    // a poor reference but still real art from this span, which beats letting
    // the image model invent the character from the text alone.
    const fallback = panelsRepo.listPanelsByChapter(chapters[chapters.length - 1].id)
    if (fallback.length > 0) panels = [fallback[Math.floor(fallback.length / 2)]]
    log.warn(`[thumbnail] hook named no usable panel; falling back to ${panels.length} panel(s)`)
  }

  const panelIds: number[] = []
  const dataUrls: string[] = []
  for (const panel of panels) {
    const path = await panelCropFile(panel)
    if (!path) continue
    try {
      const encoded = await encodePanelImage(path)
      if (!encoded) continue
      panelIds.push(panel.id)
      dataUrls.push(encoded.dataUrl)
    } finally {
      await fsp.rm(path, { force: true }).catch(() => {})
    }
  }
  return { panelIds, dataUrls }
}

/**
 * Live progress for every generate in flight, each tagged with its caller's
 * key (steps.ts thumbnailProgressKey). router.ts's `events` subscription
 * filters it down to one run.
 */
const progressBus = new EventEmitter()
progressBus.setMaxListeners(0) // one listener per open range card; none is a leak

export function onThumbnailEvent(listener: (event: ThumbnailEvent) => void): () => void {
  progressBus.on('event', listener)
  return () => progressBus.off('event', listener)
}

export interface GenerateThumbnailInput {
  seriesSlug: string
  /** The chapters this thumbnail is FOR — a range's members, or one chapter. */
  chapterIds: number[]
  /** Baked into the image in bold by the image model. Empty = no text. */
  titleText: string
  /** The creator's saved direction for this thumbnail. Empty = none. */
  userPrompt?: string
  /** Streams this run's progress under that key (steps.ts thumbnailProgressKey). Absent = silent. */
  progressKey?: string
  signal?: AbortSignal
}

export type GenerateThumbnailResult = ThumbnailGraphResult

/** A thumbnail spans chapters, so its model calls are booked to the series. */
export function generateThumbnailImage(input: GenerateThumbnailInput): Promise<GenerateThumbnailResult> {
  return withUsageScope({ seriesSlug: input.seriesSlug, stage: 'thumbnail' }, () => renderThumbnail(input))
}

async function renderThumbnail(input: GenerateThumbnailInput): Promise<GenerateThumbnailResult> {
  const { seriesSlug, chapterIds, titleText, signal } = input

  const chapters = chapterIds
    .map((id) => chaptersRepo.getChapter(id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => ({ id: c.id, chapterNumber: c.chapterNumber }))

  // Every model this takes, resolved before the first paid call: an unset
  // image model found after the hook and prompt calls would waste both.
  // The hook is text reasoning (general); the prompt writer is handed panel
  // crops, so it needs the vision model.
  const picker = new LLMService({ slot: 'general', signal, label: 'thumbnail:hook' })
  const writer = new LLMService({ slot: 'vision', signal, label: 'thumbnail:prompt' })
  // Its own instance (and label), so the review's calls are told apart from the writer's in the usage log.
  const reviewer = new LLMService({ slot: 'vision', signal, label: 'thumbnail:review' })
  const imageModel = getModelChoice('thumbnailImage').model
  getApiKey('openrouter')
  const { progressKey } = input

  const graph = createThumbnailGraph(
    {
      picker,
      writer,
      reviewer,
      loadSummaries: (span) => storySummaries(seriesSlug, span),
      loadDigestInput: (span) => ({
        seriesSlug,
        series: seriesRepo.getSeries(seriesSlug),
        characters: castRepo.listCastMembersBySeries(seriesSlug),
        panels: span.flatMap((c) => chapterPanelFacts(c.id, c.chapterNumber)),
        panelsPerChapter: thumbnailConfig.digestPanels,
      }),
      loadRefImages: refImages,
      renderImage: (prompt, references) => generateImage(prompt, { references, signal }),
      imageModel,
      logger: log,
      onProgress: progressKey
        ? (progress) => progressBus.emit('event', { ...progress, key: progressKey, at: Date.now() } satisfies ThumbnailEvent)
        : undefined,
      signal,
    },
    {
      detailChapters: thumbnailConfig.detailChapters,
      shortlistWindow: thumbnailConfig.shortlistWindow,
      refPanels: thumbnailConfig.refPanels,
      sendReferences: thumbnailConfig.sendReferences,
      fixRounds: thumbnailConfig.fixRounds,
    },
  )

  return graph.run({ seriesSlug, chapters, titleText, userPrompt: input.userPrompt ?? '' })
}

/**
 * The base image for an edit, as a data URL.
 *
 * Not `encodePanelImage`: that exists to make a tall webtoon strip cheap for a
 * vision model and returns a 768px JPEG. Here the image IS the thing being
 * edited, so it goes up as a PNG at the size the output will be — a re-encoded
 * thumbnail of a thumbnail loses a generation of detail every pass.
 */
async function encodeBaseImage(assetId: string): Promise<string> {
  const path = resolvePath(assetId)
  if (!path) throw new Error('That image is no longer on disk.')
  const png = await sharp(path).resize(thumbnailConfig.width, thumbnailConfig.height, { fit: 'cover' }).png().toBuffer()
  return `data:image/png;base64,${png.toString('base64')}`
}

export interface EditThumbnailInput {
  /** Booked to this series, like a generate. */
  seriesSlug: string
  /** The image to change — the asset the card is showing, uploaded or generated. */
  baseAssetId: string
  instruction: string
  /** Streams under the same key a generate uses, as a `render` step only. */
  progressKey?: string
  signal?: AbortSignal
}

/**
 * Changes an image the creator already has, instead of generating a new one.
 *
 * One paid call and no graph: an upload the user wants altered has no hook to
 * pick and no reference panels to cut — they said what they want, and the base
 * image already carries the characters. It reports as the `render` step alone,
 * so the same progress view serves both paths.
 */
export function editThumbnailImage(input: EditThumbnailInput): Promise<Buffer> {
  return withUsageScope({ seriesSlug: input.seriesSlug, stage: 'thumbnail' }, () => runEdit(input))
}

async function runEdit(input: EditThumbnailInput): Promise<Buffer> {
  const { progressKey } = input
  const report = (progress: ThumbnailProgress) => {
    if (progressKey) progressBus.emit('event', { ...progress, key: progressKey, at: Date.now() } satisfies ThumbnailEvent)
  }
  // Resolved before the base image is read, so a missing key fails instantly.
  const model = getModelChoice('thumbnailImage').model
  getApiKey('openrouter')
  const prompt = buildImageEditPrompt(input.instruction)

  report({ step: 'render', kind: 'start', text: '' })
  try {
    const base = await encodeBaseImage(input.baseAssetId)
    report({ step: 'render', kind: 'note', text: `Editing with ${model} — this usually takes 1–2 minutes` })
    const bytes = await generateImage(prompt, { references: [base], signal: input.signal })
    report({ step: 'render', kind: 'note', text: 'Image ready', headline: true })
    report({ step: 'render', kind: 'done', text: '' })
    return bytes
  } catch (err) {
    report({ step: 'render', kind: 'failed', text: err instanceof Error ? err.message : String(err) })
    throw err
  }
}

/** Newest chapter of a series that actually has panels — the series card's span. */
export function latestChapterIdWithPanels(seriesSlug: string): number | null {
  const withPanels = chaptersRepo.listChaptersBySeries(seriesSlug).filter((c) => c.panelCount > 0)
  if (withPanels.length === 0) return null
  return withPanels.reduce((a, b) => (b.chapterNumber > a.chapterNumber ? b : a)).id
}
