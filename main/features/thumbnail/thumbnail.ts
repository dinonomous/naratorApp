import fsp from 'fs/promises'
import { config, thumbnailConfig } from '~/core/config'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import { getApiKey, getModelChoice } from '~/shared/settings'
import log from '~/core/logger'
import { panelCropFile } from '~/shared/media/panelImage'
import { generateImage } from './openrouterImage'
import {
  buildDigest,
  buildImagePromptInstructions,
  HookPickSchema,
  parsePanelRef,
  PICK_HOOK_INSTRUCTIONS,
  type ThumbnailPanelFacts,
} from './prompts'
import type { Panel } from '~/shared/db/schema'

/**
 * One generator, two entry points: a chapter range passes its member chapter
 * ids, the series-level card passes its latest chapter. Standalone and
 * on-demand — deliberately NOT in `STAGE_ORDER`/`runChapterPipeline`.
 *
 *   digest -> pick the peak -> crop those panels -> write the prompt -> FLUX
 *
 * Strictly sequential with no branching, so it is a function and not a
 * StateGraph (contrast narration/graph.ts, which earns one by pipelining two
 * phases concurrently). If a "score the image and retry" loop is ever wanted,
 * that is when this becomes a graph.
 *
 * Every step reads the CALLER'S chapters only. That is the whole point: the
 * old version always built from the series' latest chapter, so every range of
 * a series got the same picture with a different badge stamped on it.
 */

/** Narration + vision for one chapter, joined on panelIndex. */
function chapterPanelFacts(chapterId: number, chapterNumber: number): ThumbnailPanelFacts[] {
  const vision = new Map(
    visionResultsRepo.listLatestVisionResultsByChapter(chapterId).map((v) => [v.panelIndex, v]),
  )
  const narration = new Map(
    narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId).map((n) => [n.panelIndex, n]),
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

/** Resolves the refs the hook pick returned back to real panel rows, in its order. */
function resolveRefPanels(
  refs: string[],
  chapters: { id: number; chapterNumber: number }[],
  limit: number,
): Panel[] {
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

export interface GenerateThumbnailInput {
  seriesSlug: string
  /** The chapters this thumbnail is FOR — a range's members, or one chapter. */
  chapterIds: number[]
  /** Baked into the image in bold by the image model. Empty = no text. */
  titleText: string
  signal?: AbortSignal
}

export interface GenerateThumbnailResult {
  bytes: Buffer
  hook: string
  prompt: string
  refPanelIds: number[]
}

export async function generateThumbnailImage(
  input: GenerateThumbnailInput,
): Promise<GenerateThumbnailResult> {
  const { seriesSlug, chapterIds, titleText, signal } = input

  const chapters = chapterIds
    .map((id) => chaptersRepo.getChapter(id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .sort((a, b) => a.chapterNumber - b.chapterNumber)
  if (chapters.length === 0) throw new Error('No chapters to build a thumbnail from.')

  // Every model this takes, resolved before the first paid call: an unset
  // image model found after the hook and prompt calls would waste both.
  // The hook is text reasoning (general); the prompt writer is handed panel
  // crops, so it needs the vision model.
  const picker = new LLMService({ slot: 'general', signal, label: 'thumbnail:hook' })
  const writer = new LLMService({ slot: 'vision', signal, label: 'thumbnail:prompt' })
  getModelChoice('thumbnailImage')
  getApiKey('openrouter')

  // 1. Digest: this span's narration + visual facts, nothing outside it.
  const panelFacts = chapters.flatMap((c) => chapterPanelFacts(c.id, c.chapterNumber))
  if (panelFacts.length === 0) {
    throw new Error(
      `Chapters ${chapters.map((c) => c.chapterNumber).join(', ')} have no narration or vision results yet — ` +
        'run the pipeline through narration first.',
    )
  }
  const digest = buildDigest({
    seriesSlug,
    series: seriesRepo.getSeries(seriesSlug),
    characters: castRepo.listCastMembersBySeries(seriesSlug),
    panels: panelFacts,
    panelsPerChapter: thumbnailConfig.digestPanels,
  })

  // 2. Pick the peak of THIS span, and which panels show it. Its own model and
  //    thinking budget: this is a ranking judgement over the whole range, and
  //    it is the one call that decides whether the thumbnail is about the right
  //    thing at all — the thumbnailHook slot.
  const pick = await picker.generateParsed(
    `${PICK_HOOK_INSTRUCTIONS}\n\n--- CHAPTERS ---\n\n${digest}`,
    HookPickSchema,
    { accept: (v) => Boolean(v.hook.trim()) },
  )
  // zod's `.default()` applies during parsing but `z.infer` still types the
  // field as possibly-undefined — same known gap the vision and thumbnail
  // compose steps both work around. Normalise once, here.
  const beats = pick.beats ?? []

  // Via the logger, NOT console.log: electron-log only mirrors what goes
  // through it into userData/logs/main.log, so a console.log here is invisible
  // the moment the dev console is gone — which is exactly when someone asks
  // why the thumbnail sold the wrong moment. The per-chapter survey is logged
  // too: it is the record of what the model considered before it chose.
  log.info(
    `[thumbnail] hook pick (${picker.model}) ` +
      `over ${chapters.length} chapter(s) [${chapters.map((c) => c.chapterNumber).join(',')}]`,
  )
  for (const [i, peak] of (pick.chapterPeaks ?? []).entries()) {
    const where = chapters[i] ? `ch${chapters[i].chapterNumber}` : `#${i + 1}`
    log.info(`[thumbnail]   considered ${where}: ${peak}`)
  }
  log.info(`[thumbnail] chose: ${pick.hook}`)
  for (const [i, beat] of beats.entries()) log.info(`[thumbnail]   beat ${i + 1}: ${beat}`)
  log.info(`[thumbnail] panels: ${pick.panelRefs.join(', ') || 'none'} | reason: ${pick.reason ?? ''}`)

  // 3. Reference panels — cut live from the chapter raw image, no stored asset.
  let refPanels = resolveRefPanels(pick.panelRefs, chapters, thumbnailConfig.refPanels)
  if (refPanels.length === 0) {
    // The pick named nothing resolvable. A middle panel of the last chapter is
    // a poor reference but still real art from this span, which beats letting
    // the image model invent the character from the text alone.
    const fallback = panelsRepo.listPanelsByChapter(chapters[chapters.length - 1].id)
    if (fallback.length > 0) refPanels = [fallback[Math.floor(fallback.length / 2)]]
    log.warn(`[thumbnail] hook named no usable panel; falling back to ${refPanels.length} panel(s)`)
  }

  const cropPaths: string[] = []
  try {
    for (const panel of refPanels) {
      const path = await panelCropFile(panel)
      if (path) cropPaths.push(path)
    }
    const encoded = await Promise.all(cropPaths.map((p) => encodePanelImage(p)))
    const refDataUrls = encoded.filter((e): e is NonNullable<typeof e> => Boolean(e)).map((e) => e.dataUrl)

    // 4. Write the image prompt FROM the art, not from a template.
    const titleForImage = (titleText.trim() || pick.title_text || '').trim()
    const parts: ContentPart[] = [
      { type: 'text', text: buildImagePromptInstructions(pick.hook, beats, titleForImage) },
      ...refDataUrls.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
    ]
    const prompt = (await writer.generateWithContent(parts)).trim().replace(/^```[a-z]*\n?|```$/g, '').trim()
    if (!prompt) throw new Error('The prompt writer returned nothing.')
    log.info(`[thumbnail] prompt (${prompt.length} chars): ${prompt.slice(0, 200)}...`)

    // 5. Whether the crops ALSO go to the image model is the identity-vs-style
    //    trade-off documented on `thumbnailConfig.sendReferences`. With them,
    //    face and wardrobe track the source closely but the rendering drifts
    //    toward the source's own line work; without them, the character sheet
    //    in the prompt is all the identity there is. The style override in the
    //    prompt applies in both cases.
    const bytes = await generateImage(prompt, {
      references: thumbnailConfig.sendReferences ? refDataUrls : undefined,
      signal,
    })

    return {
      bytes,
      hook: pick.hook,
      prompt,
      refPanelIds: refPanels.map((p) => p.id),
    }
  } finally {
    for (const p of cropPaths) await fsp.rm(p, { force: true }).catch(() => {})
  }
}

/** Newest chapter of a series that actually has panels — the series card's span. */
export function latestChapterIdWithPanels(seriesSlug: string): number | null {
  const withPanels = chaptersRepo.listChaptersBySeries(seriesSlug).filter((c) => c.panelCount > 0)
  if (withPanels.length === 0) return null
  return withPanels.reduce((a, b) => (b.chapterNumber > a.chapterNumber ? b : a)).id
}
