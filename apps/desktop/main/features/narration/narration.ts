import { config } from '~/core/config'
import log from '~/core/logger'
import { LLMService } from '~/shared/llm/llmService'
import { createNarrationGraph, type NarrationGraphResult, type NarrativeChunk } from './graph'
import { formatPriorPanelsBlock, type VisionPanelFacts } from './prompts/continuity'
import { buildNarrationPrompt, formatResolvedCastFromStore, formatSeriesContext } from './prompts/narration'
import { getNarrationSampling, validateMode, validateNarrationPerson } from './prompts/personality'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import * as storyMemory from './storyMemory'
import type { StageRunContext } from '~/pipeline/types'

const CONTINUITY_LINE_COUNT = 8

/**
 * Built from narrate's own prose, NOT from the tagged chunks it becomes.
 *
 * That is what lets narrate(N+1) start before tag(N) finishes: reading it back
 * out of story memory would make every batch wait for the attribution pass that
 * writes it. The content is the same either way — tag only splits narrate's
 * wording, it never rewrites it (see TAG_OUTPUT) — so the hint loses nothing by
 * reading the prose directly, one batch earlier.
 */
function continuityHint(spokenSoFar: string[]): string {
  const tail = spokenSoFar
    .join(' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(-CONTINUITY_LINE_COUNT)
  if (tail.length === 0) return ''
  return (
    'Lines you have already spoken in this chapter, most recent last. Everything here is established:\n' +
    "whatever you called a person in these lines is that person's name for the rest of the chapter,\n" +
    'and these beats have already been told. Continue straight on from them — same voice, same\n' +
    'identifiers — without re-telling a beat or reusing a phrasing:\n' +
    tail.map((line) => `- ${line}`).join('\n')
  )
}

function persistBatchHooks(seriesSlug: string, chunks: NarrativeChunk[]): void {
  for (const chunk of chunks) {
    if (chunk.narration.trim()) {
      storyMemory.appendRecentChunk(seriesSlug, {
        panelId: chunk.panelId,
        narration: chunk.narration,
        emotion: chunk.emotion,
        intensity: chunk.intensity,
        openHook: chunk.openHook,
        resolvedHook: chunk.resolvedHook,
      })
    }
    if (chunk.openHook) storyMemory.addOpenHook(seriesSlug, chunk.openHook)
    if (chunk.resolvedHook) storyMemory.resolveHook(seriesSlug, chunk.resolvedHook)
  }
}

/**
 * One row per panel, in panel order, with consecutive duplicate lines blanked.
 *
 * A panel can be narrated twice (a retried batch, an overlapping re-run) — last
 * write wins. A blanked duplicate keeps its row rather than being dropped: the
 * row is what records that the panel WAS narrated, and empty narration already
 * means "skip" to TTS and video (video.ts's collectValidPanels).
 */
function finalizeChunks(chunks: NarrativeChunk[]): NarrativeChunk[] {
  const byPanel = new Map<number, NarrativeChunk>()
  for (const c of chunks) byPanel.set(c.panelId, c)

  const ordered = [...byPanel.values()].sort((a, b) => a.panelId - b.panelId)

  let lastText = ''
  for (const c of ordered) {
    const text = c.narration.trim()
    if (!text) continue
    if (text.toLowerCase() === lastText.toLowerCase()) c.narration = ''
    else lastText = text
  }
  return ordered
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
  const panelFacts: VisionPanelFacts[] = visionRows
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

  // Text-only panels (a lone bubble, a caption card): castId's verdict, plus anything OCR read on a
  // chapter identified before that verdict was stored. Whoever read the text (OCR, or the vision model
  // when OCR was unsure), the narrator hears it as story facts but the panel assigner is never offered
  // the panel: no segment, so no voice and no clip.
  const textOnly = new Set([
    ...panels.filter((p) => p.textOnly).map((p) => p.panelIndex),
    ...visionRows.filter((v) => v.model === TEXT_ONLY_MODEL).map((v) => v.panelIndex),
  ])

  if (panelFacts.length === 0) {
    console.log(`[Narration Stage] No vision results found for chapter #${ctx.chapterNumber}`)
    return
  }

  console.log(`[Narration Stage] Found ${panelFacts.length} panel facts from vision stage`)

  const series = seriesRepo.getSeries(ctx.seriesSlug)
  const personalityMode = validateMode(series?.narratorMode)
  const narrationPerson = validateNarrationPerson(series?.narrationPerson, personalityMode)
  const sampling = getNarrationSampling(personalityMode)

  // narrate carries the mode's sampling — that looseness is the voice.
  const narrateLlm = new LLMService({
    slot: 'narrate',
    temperature: sampling.temperature,
    topP: sampling.topP,
    topK: sampling.topK,
    signal: ctx.signal,
  })

  // tag is mechanical: it picks segment ranges against a schema. Creative
  // sampling there buys nothing and costs attribution accuracy, so it runs
  // greedy (LLMService defaults temperature to 0) on the schema-capable model —
  // its own instance even when both slots name the same model.
  const tagLlm = new LLMService({ slot: 'general', signal: ctx.signal, label: 'tag' })

  const llm = tagLlm // story-memory summarisation reuses the schema-capable one

  const narrationGraph = createNarrationGraph({ narrate: narrateLlm, tag: tagLlm }, ctx.signal, {
    // Plain console.log only reaches whichever terminal spawned the process —
    // the real logger writes to userData/logs/main.log too, so narrate/tag
    // output is inspectable after the fact regardless of who started the app.
    logger: { log: (m) => log.info(m), warn: (m) => log.warn(m) },
  })

  const characterRows = castRepo.listCastMembersBySeries(ctx.seriesSlug)
  const resolvedCast = formatResolvedCastFromStore(characterRows)

  const masterChunks: NarrativeChunk[] = []
  const batchSize = config.narrationBatchSize
  const batches: VisionPanelFacts[][] = []
  for (let i = 0; i < panelFacts.length; i += batchSize) {
    batches.push(panelFacts.slice(i, i + batchSize))
  }

  // Seeded from story memory so the first batch still sees where the previous
  // chapter left off; every batch after that appends its own prose (see
  // continuityHint).
  const spokenSoFar = storyMemory
    .getRecentChunks(ctx.seriesSlug)
    .map((c) => (c.narration ?? '').trim())
    .filter(Boolean)

  // Progress: `tagged` is the only count that means a panel is FINISHED.
  // Narrated-but-not-yet-attributed panels get half credit so the bar still
  // moves during the long narrate call instead of sitting still for minutes.
  // Both counters only ever increase, so the bar cannot run backwards.
  let narrated = 0
  let tagged = 0
  const reportProgress = (note: string) => {
    const done = Math.min(totalPanels, tagged + Math.floor((narrated - tagged) / 2))
    ctx.onProgress?.(done, totalPanels, `${done}/${totalPanels} panels — ${note}`)
  }

  // tag(N) is left in flight while narrate(N+1) runs; `pending` holds it until
  // the next iteration collects it. Collecting before firing the next tag keeps
  // the tag calls themselves ordered, which openHooks depends on.
  let pending: {
    promise: Promise<NarrationGraphResult>
    panels: number
  } | null = null
  const collectPending = async () => {
    if (!pending) return
    const { promise, panels } = pending
    pending = null
    const { chunks } = await promise
    console.log(`[Narration Stage] Generated ${chunks.length} narration chunks for batch`)
    persistBatchHooks(ctx.seriesSlug, chunks)
    masterChunks.push(...chunks)
    tagged += panels
    reportProgress('attributed')
  }

  try {
    for (const [batchIndex, batchFacts] of batches.entries()) {
      ctx.signal.throwIfAborted()
      const meaningful = batchFacts.filter((pf) => pf.isMeaningful)
      const assignable = meaningful.filter((pf) => !textOnly.has(pf.panelId))

      console.log(
        `[Narration Stage] Processing batch ${batchIndex + 1}/${batches.length} (panels ${batchFacts[0].panelId} to ${batchFacts[batchFacts.length - 1].panelId})`,
      )

      if (assignable.length === 0) {
        console.log(`[Narration Stage] Skipping batch (${batchFacts.length} non-meaningful or text-only panels)`)
        narrated += batchFacts.length
        tagged += batchFacts.length
        reportProgress('skipped')
        continue
      }

      const memoryContext = storyMemory.getNarrationContext(ctx.seriesSlug, ctx.chapterNumber)
      const priorPanelsBlock = formatPriorPanelsBlock(panelFacts, meaningful[0].panelId)
      const isChapterOpen = meaningful[0].panelId === 1

      const batchPanelDbIds = meaningful.map((pf) => panelIndexToDbId.get(pf.panelId)).filter((id): id is number => id !== undefined)
      // Only the characters castId actually detected on THIS batch's panels — a
      // 15-character series was otherwise paying for ~13 irrelevant bios per call.
      const batchCharacters = castRepo.listCastMembersOnPanels(ctx.seriesSlug, batchPanelDbIds)
      const characterCards = storyMemory.formatCharacterCards(batchCharacters)
      const characterContext = characterCards ? `## Known Characters\n${characterCards}` : ''

      const prompt = buildNarrationPrompt(memoryContext, characterContext, meaningful, {
        seriesContext: formatSeriesContext(series, ctx.chapterNumber),
        resolvedCastContext: resolvedCast,
        continuityHint: continuityHint(spokenSoFar),
        personalityMode,
        narrationPerson,
        isChapterOpen,
        priorPanelsBlock,
        language: config.narrationLanguage,
      })

      const narratedText = await narrationGraph.narrate({ prompt })
      if (narratedText.trim()) spokenSoFar.push(narratedText.trim())
      narrated += batchFacts.length
      reportProgress('narrated')

      // Collect the PREVIOUS batch's tag — by now it has been running for the
      // whole of this batch's narrate call, so this usually returns immediately.
      await collectPending()

      pending = {
        promise: narrationGraph.tag({
          narratedText,
          expectedIds: meaningful.map((pf) => pf.panelId),
          openHooks: storyMemory.getOpenHooks(ctx.seriesSlug),
          panelFacts: meaningful,
        }),
        panels: batchFacts.length,
      }
    }
    await collectPending()
  } finally {
    // Cancellation throws out of the loop with tag(N) still in flight. Nobody
    // would await that promise, and tagNode rethrows 'cancelled' rather than
    // swallowing it — an unobserved rejection that electron-unhandled turns
    // into a process-level error dialog. Observe and discard it.
    if (pending) {
      pending.promise.catch(() => {})
      pending = null
    }
  }

  const finalChunks = finalizeChunks(masterChunks)

  // A description-refresh pass used to run here and was disabled, then deleted
  // (2026-09-20) along with the rest of the dead enrolment chain. It was the
  // single most expensive call in the run — 270s and 10,644 output tokens on one
  // chapter — spent re-describing cast the registry already has, after every
  // panel was already narrated, and nothing downstream read it. If it comes
  // back it should be gated on "did this chapter reveal anything new", not run
  // unconditionally over the whole registry. See docs/jev.md.

  console.log(`[Narration Stage] Finalizing chapter story memory...`)
  await storyMemory.finalizeChapter(
    llm,
    ctx.seriesSlug,
    ctx.chapterId,
    ctx.chapterNumber,
    finalChunks.map((c) => ({ panelId: c.panelId, narration: c.narration })),
  )

  // One write for the whole chapter: anything this run did NOT narrate must not
  // keep the previous run's line (see replaceChapterNarration).
  narrationResultsRepo.replaceChapterNarration(
    ctx.chapterId,
    finalChunks.flatMap((chunk) => {
      const panelDbId = panelIndexToDbId.get(chunk.panelId)
      if (!panelDbId) return []
      return [
        {
          panelId: panelDbId,
          text: chunk.narration,
          emotion: chunk.emotion,
          intensity: chunk.intensity,
          // Dead column: video reads audio_results.durationSeconds, never this. See schema.ts.
          duration: null,
          voiceSpeed: chunk.voiceSpeed,
          voiceTension: chunk.voiceTension,
          voicePause: chunk.voicePause,
          exaggeration: null,
          delivery: null,
          openHook: chunk.openHook,
          resolvedHook: chunk.resolvedHook,
        },
      ]
    }),
  )

  console.log(`[Narration Stage] Completed narration stage for ${ctx.seriesSlug} #${ctx.chapterNumber}`)
}
