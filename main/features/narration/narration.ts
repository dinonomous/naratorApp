import { config } from '~/core/config'
import { LLMService, type ThinkingLevel } from '~/shared/llm/llmService'
import {
  narrationContainsForbiddenNames,
  normalizeEmotion,
  sanitizeNarration,
  scrubForbiddenNames,
} from './narrationGuard'
import { applyChunkPacing } from './pacing'
import { formatPriorPanelsBlock, type PanelFactsLike } from './prompts/continuity'
import {
  buildNarrationPrompt,
  buildToneBrief,
  formatResolvedCastFromStore,
  formatSeriesContext,
  NarrationBatchSchema,
} from './prompts/narration'
import { getNarrationSampling, validateMode, validateNarrationPerson } from './prompts/personality'
import { refreshCharacterDescriptions } from '~/features/cast/castEnroll'
import { registerCharacterFromPanels } from '~/features/cast/castRegistry'
import * as charactersRepo from '~/shared/db/repository/characters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import type { CharacterRow, Panel } from '~/shared/db/schema'
import * as storyMemory from './storyMemory'
import type { StageRunContext } from '~/pipeline/types'

const CONTINUITY_LINE_COUNT = 8

interface PanelFacts {
  panelId: number // panelIndex, matches Python's "panel_id"
  characterDialogue: string
  scene: string
  continuity: string
  environment: string
  isMeaningful: boolean
  extractionFailed: boolean
  skipReason: string | null
}

interface NarrativeChunk {
  panelId: number
  narration: string
  emotion: string
  intensity: number
  duration: number
  voiceSpeed: number
  voiceTension: number
  voicePause: number
  openHook: string | null
  resolvedHook: string | null
}

function toFactsJson(pf: PanelFacts): Record<string, unknown> {
  return {
    panel_id: pf.panelId,
    character_dialogue: pf.characterDialogue,
    scene: pf.scene,
    continuity: pf.continuity,
    environment: pf.environment,
    extraction_failed: pf.extractionFailed,
    is_meaningful: pf.isMeaningful,
    skip_reason: pf.skipReason,
    trim_bbox: null,
  }
}

function toPanelFactsLike(pf: PanelFacts): PanelFactsLike {
  return {
    panelId: pf.panelId,
    scene: pf.scene,
    continuity: pf.continuity,
    environment: pf.environment,
    characterDialogue: pf.characterDialogue,
  }
}

/** Characters actually named in this batch's panels — see storyMemory.formatCharacterCards. */
function charactersInBatch(rows: CharacterRow[], batchFacts: PanelFacts[]): CharacterRow[] {
  const text = batchFacts
    .map((pf) => `${pf.characterDialogue} ${pf.scene}`)
    .join(' ')
    .toLowerCase()
  return rows.filter((r) => text.includes(r.name.toLowerCase()))
}

function continuityHint(seriesSlug: string): string {
  const recent = storyMemory.getRecentChunks(seriesSlug)
  const tail = recent
    .slice(-CONTINUITY_LINE_COUNT)
    .map((c) => String((c as { narration?: unknown }).narration ?? '').trim())
    .filter(Boolean)
  if (tail.length === 0) return ''
  return (
    'Previous narration (continue voice — do not repeat phrasing or emotional beats):\n' +
    tail.map((line) => `- ${line}`).join('\n')
  )
}

interface NewCharacterFlag {
  name: string
  panelIds: number[]
  note: string
}

async function tryGenerateNarrationChunks(
  llm: LLMService,
  prompt: string,
  knownNames: string[],
  signal: AbortSignal,
): Promise<{ chunks: NarrativeChunk[]; newCharacters: NewCharacterFlag[] }> {
  for (let attempt = 1; attempt <= config.narrationMaxRetries; attempt++) {
    if (signal.aborted) throw new Error('cancelled')
    try {
      console.log(`[Narration Stage] LLM generation attempt ${attempt}/${config.narrationMaxRetries}...`)
      const extra =
        attempt > 1
          ? '\nSTRICT: Use only character names from the cast list. ' +
            'Never use unknown, new character, or other as names. Rewrite every chunk.\n'
          : ''
      // Schema-validated (NarrationBatchSchema) — LLMService itself now
      // handles shape failures (a cheap same-call repair, then its own
      // retry budget) before this ever throws, so a chunk reaching here
      // always has panel_id/narration/emotion/intensity/hooks present.
      const result = await llm.generateParsed(prompt + extra, NarrationBatchSchema)

      const chunks: NarrativeChunk[] = []
      for (const c of result.chunks) {
        // zod's `.default()` only coerces the *input*; the resolved output
        // type still carries `| undefined` (same known gap documented on
        // vision.ts/thumbnail.ts's schemas) — `?? fallback` here matches the
        // schema's own defaults, just enforced again for the type checker.
        const emotion = normalizeEmotion(c.emotion ?? 'neutral')
        const intensity = c.intensity ?? 0

        let narr = sanitizeNarration(c.narration ?? '', knownNames)
        if (narr.trim() && narrationContainsForbiddenNames(narr)) {
          narr = scrubForbiddenNames(narr, knownNames)
        }

        const pacing = applyChunkPacing(emotion, intensity, narr)

        chunks.push({
          panelId: c.panel_id,
          narration: narr,
          emotion,
          intensity,
          duration: pacing.duration,
          voiceSpeed: pacing.voiceSpeed,
          voiceTension: pacing.voiceTension,
          voicePause: pacing.voicePause,
          // "" is the LLM's normal "no hook here" answer (see JSON_OUTPUT) —
          // coerce to null to match the narration_results column and
          // persistBatchHooks's `if (chunk.openHook)` truthy check.
          openHook: c.open_hook || null,
          resolvedHook: c.resolved_hook || null,
        })
      }

      const newCharacters = (result.new_characters ?? [])
        .map((c) => ({
          name: (c.name ?? '').trim(),
          // Dedupe: the model happily lists the same panel three times, which
          // would send the same image three times and defeat the comparison.
          panelIds: [...new Set(c.panel_ids ?? [])].slice(0, config.castEnrollCandidatePanels),
          note: c.note ?? '',
        }))
        .filter((c) => c.name && c.panelIds.length > 0 && !narrationContainsForbiddenNames(c.name))

      return { chunks, newCharacters }
    } catch (err) {
      if (err instanceof Error && err.message === 'cancelled') throw err
      const message = err instanceof Error ? err.message : String(err)
      console.warn(`[Narration Stage] Retry narration (${attempt}/${config.narrationMaxRetries}): ${message}`)
    }
  }
  console.warn(`[Narration Stage] Failed narration batch after ${config.narrationMaxRetries} attempts.`)
  return { chunks: [], newCharacters: [] }
}

function persistBatchHooks(seriesSlug: string, chunks: NarrativeChunk[]): void {
  for (const chunk of chunks) {
    if ((chunk.narration || '').trim()) {
      storyMemory.appendRecentChunk(seriesSlug, {
        panel_id: chunk.panelId,
        narration: chunk.narration,
        emotion: chunk.emotion,
        intensity: chunk.intensity,
        duration: chunk.duration,
        voice_speed: chunk.voiceSpeed,
        voice_tension: chunk.voiceTension,
        voice_pause: chunk.voicePause,
        exaggeration: null,
        delivery: null,
        open_hook: chunk.openHook,
        resolved_hook: chunk.resolvedHook,
      })
    }
    if (chunk.openHook) storyMemory.addOpenHook(seriesSlug, chunk.openHook)
    if (chunk.resolvedHook) storyMemory.resolveHook(seriesSlug, chunk.resolvedHook)
  }
}

function dedupeNarrativeChunks(chunks: NarrativeChunk[]): NarrativeChunk[] {
  const seen = new Map<number, NarrativeChunk>()
  for (const c of chunks) seen.set(c.panelId, c)
  return [...seen.values()].sort((a, b) => a.panelId - b.panelId)
}

function suppressRepeatedNarration(chunks: NarrativeChunk[]): NarrativeChunk[] {
  let lastText = ''
  for (const c of chunks) {
    const text = (c.narration || '').trim()
    if (!text) continue
    if (text.toLowerCase() === lastText.toLowerCase()) {
      c.narration = ''
    } else {
      lastText = text
    }
  }
  return chunks
}

/**
 * Enrolls the characters this batch flagged. Every rejection here is silent and
 * cheap: the narrator flags them again next batch or next chapter. Returns how
 * many actually landed in the registry.
 */
async function enrollFlaggedCharacters(
  ctx: StageRunContext,
  flagged: NewCharacterFlag[],
  opts: { known: CharacterRow[]; panelByIndex: Map<number, Panel>; remaining: number },
): Promise<number> {
  if (opts.remaining <= 0) {
    console.warn(`[Narration Stage] Cast enrollment cap reached — ignoring ${flagged.length} flagged name(s)`)
    return 0
  }

  const seen = new Set(opts.known.map((c) => c.name.trim().toLowerCase()))
  let registered = 0

  for (const flag of flagged) {
    if (ctx.signal.aborted) throw new Error('cancelled')
    if (registered >= opts.remaining) break

    const key = flag.name.toLowerCase()
    // The narrator re-flags known cast constantly despite the prompt rule, and
    // an upsert would silently replace a good reference face with a worse one.
    if (seen.has(key)) continue
    seen.add(key)

    const candidates = flag.panelIds
      .map((id) => opts.panelByIndex.get(id))
      .filter((p): p is Panel => !!p)
    if (candidates.length === 0) {
      console.warn(
        `[Narration Stage] Flagged "${flag.name}" on panels ${flag.panelIds.join(', ')}, none of which are in this chapter`,
      )
      continue
    }

    const row = await registerCharacterFromPanels({
      seriesSlug: ctx.seriesSlug,
      chapterId: ctx.chapterId,
      chapterNumber: ctx.chapterNumber,
      candidates,
      name: flag.name,
      note: flag.note,
      signal: ctx.signal,
    })
    if (row) registered++
  }

  return registered
}

/** End-of-chapter pass: the narration just written is what teaches roles. */
async function refreshCastDescriptions(
  llm: LLMService,
  seriesSlug: string,
  narrationLines: string[],
): Promise<void> {
  const rows = charactersRepo.listCharactersBySeries(seriesSlug)
  const named = new Set(
    narrationLines.join(' ').toLowerCase().match(/[a-z']+/g) ?? [],
  )
  // Only characters this chapter actually narrated — sending the whole registry
  // invites rewrites of entries the chapter never mentioned.
  const appeared = rows.filter((r) =>
    r.name
      .toLowerCase()
      .split(/\s+/)
      .some((part) => named.has(part)),
  )
  if (appeared.length === 0) return

  const updates = await refreshCharacterDescriptions(llm, appeared, narrationLines)
  for (const u of updates) {
    const row = appeared.find((r) => r.name.toLowerCase() === u.name.trim().toLowerCase())
    if (row) charactersRepo.updateCharacter(row.id, { description: u.description.trim() })
  }
  if (updates.length > 0) {
    console.log(`[Narration Stage] Updated ${updates.length} character description(s)`)
  }
}

const VALID_THINKING_LEVELS = new Set(['low', 'medium', 'high'])

function resolveThinkingLevel(raw: string): ThinkingLevel | undefined {
  return VALID_THINKING_LEVELS.has(raw) ? (raw as ThinkingLevel) : undefined
}

export async function narrationStage(ctx: StageRunContext): Promise<void> {
  console.log(`[Narration Stage] Starting narration for ${ctx.seriesSlug} #${ctx.chapterNumber}`)
  const panels = panelsRepo.listPanelsByChapter(ctx.chapterId)
  const panelIndexToDbId = new Map(panels.map((p) => [p.panelIndex, p.id]))
  const totalPanels = panels.length

  if (totalPanels === 0) {
    console.log(`[Narration Stage] No panels found for chapter #${ctx.chapterNumber}`)
    return
  }

  ctx.onProgress?.(0, totalPanels, `0/${totalPanels} panels`)

  const visionRows = visionResultsRepo.listLatestVisionResultsByChapter(ctx.chapterId)
  const panelFacts: PanelFacts[] = visionRows
    .map((v) => ({
      panelId: v.panelIndex,
      characterDialogue: v.characterDialogue ?? '',
      scene: v.scene ?? '',
      continuity: v.continuity ?? '',
      environment: v.environment ?? '',
      isMeaningful: v.isMeaningful,
      extractionFailed: v.extractionFailed,
      skipReason: v.skipReason,
    }))
    .sort((a, b) => a.panelId - b.panelId)

  if (panelFacts.length === 0) {
    console.log(`[Narration Stage] No vision results found for chapter #${ctx.chapterNumber}`)
    return
  }

  console.log(`[Narration Stage] Found ${panelFacts.length} panel facts from vision stage`)

  const series = seriesRepo.getSeries(ctx.seriesSlug)
  const personalityMode = validateMode(series?.narratorMode)
  const narrationPerson = validateNarrationPerson(series?.narrationPerson, personalityMode)
  const sampling = getNarrationSampling(personalityMode)

  const llm = new LLMService({
    model: config.geminiNarrationModel,
    temperature: sampling.temperature,
    topP: sampling.topP,
    topK: sampling.topK,
    thinkingLevel: resolveThinkingLevel(config.geminiNarrationThinkingLevel),
    signal: ctx.signal,
    label: 'narration',
  })

  // Mutable across batches: a character enrolled in batch 1 has to be in the
  // cast list batch 2 sees, or the narrator flags them again on every batch.
  let characterRows = charactersRepo.listCharactersBySeries(ctx.seriesSlug)
  let allNames = characterRows.map((c) => c.name)
  let resolvedCast = formatResolvedCastFromStore(characterRows)
  const panelByIndex = new Map(panels.map((p) => [p.panelIndex, p]))
  let enrolledThisChapter = 0

  const masterChunks: NarrativeChunk[] = []
  const batchSize = config.narrationBatchSize

  for (let i = 0; i < panelFacts.length; i += batchSize) {
    if (ctx.signal.aborted) throw new Error('cancelled')
    const batchFacts = panelFacts.slice(i, i + batchSize)
    const meaningful = batchFacts.filter((pf) => pf.isMeaningful)

    console.log(`[Narration Stage] Processing batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(panelFacts.length / batchSize)} (panels ${batchFacts[0].panelId} to ${batchFacts[batchFacts.length - 1].panelId})`)

    if (meaningful.length === 0) {
      console.log(`[Narration Stage] Skipping batch (${batchFacts.length} non-meaningful panels)`)
      const processedCount = Math.min(i + batchSize, totalPanels)
      ctx.onProgress?.(processedCount, totalPanels, `${processedCount}/${totalPanels} panels`)
      continue
    }

    const memoryContext = storyMemory.getNarrationContext(ctx.seriesSlug, ctx.chapterNumber)
    const hint = continuityHint(ctx.seriesSlug)
    const priorPanelsBlock = formatPriorPanelsBlock(panelFacts.map(toPanelFactsLike), meaningful[0].panelId)
    const isChapterOpen = meaningful[0].panelId === 1

    const toneBrief = buildToneBrief(meaningful, { chapter: ctx.chapterNumber, series })
    const factsJson = JSON.stringify(meaningful.map(toFactsJson), null, 2)

    const batchCharacters = charactersInBatch(characterRows, meaningful)
    const characterCards = storyMemory.formatCharacterCards(batchCharacters)
    const characterContext = characterCards ? `## Known Characters\n${characterCards}` : ''

    const prompt = buildNarrationPrompt(memoryContext, characterContext, factsJson, {
      seriesContext: formatSeriesContext(series),
      resolvedCastContext: resolvedCast,
      continuityHint: hint,
      toneBrief,
      personalityMode,
      narrationPerson,
      isChapterOpen,
      priorPanelsBlock,
    })

    const { chunks: batchChunks, newCharacters } = await tryGenerateNarrationChunks(
      llm,
      prompt,
      allNames,
      ctx.signal,
    )
    console.log(`[Narration Stage] Generated ${batchChunks.length} narration chunks for batch`)
    persistBatchHooks(ctx.seriesSlug, batchChunks)
    masterChunks.push(...batchChunks)

    if (newCharacters.length > 0) {
      const registered = await enrollFlaggedCharacters(ctx, newCharacters, {
        known: characterRows,
        panelByIndex,
        remaining: config.castEnrollMaxPerChapter - enrolledThisChapter,
      })
      if (registered > 0) {
        enrolledThisChapter += registered
        characterRows = charactersRepo.listCharactersBySeries(ctx.seriesSlug)
        allNames = characterRows.map((c) => c.name)
        resolvedCast = formatResolvedCastFromStore(characterRows)
      }
    }

    const processedCount = Math.min(i + batchSize, totalPanels)
    ctx.onProgress?.(processedCount, totalPanels, `${processedCount}/${totalPanels} panels`)
  }

  const finalChunks = suppressRepeatedNarration(dedupeNarrativeChunks(masterChunks))

  const narratedLines = finalChunks.map((c) => c.narration.trim()).filter(Boolean)
  await refreshCastDescriptions(llm, ctx.seriesSlug, narratedLines)

  console.log(`[Narration Stage] Finalizing chapter story memory...`)
  await storyMemory.finalizeChapter(
    llm,
    ctx.seriesSlug,
    ctx.chapterId,
    ctx.chapterNumber,
    finalChunks.map((c) => ({ panelId: c.panelId, narration: c.narration })),
  )

  for (const chunk of finalChunks) {
    const panelDbId = panelIndexToDbId.get(chunk.panelId)
    if (!panelDbId) continue
    narrationResultsRepo.insertNarrationResult({
      panelId: panelDbId,
      text: chunk.narration,
      emotion: chunk.emotion,
      intensity: chunk.intensity,
      duration: chunk.duration,
      voiceSpeed: chunk.voiceSpeed,
      voiceTension: chunk.voiceTension,
      voicePause: chunk.voicePause,
      exaggeration: null,
      delivery: null,
      openHook: chunk.openHook,
      resolvedHook: chunk.resolvedHook,
    })
  }

  console.log(`[Narration Stage] Completed narration stage for ${ctx.seriesSlug} #${ctx.chapterNumber}`)
}
