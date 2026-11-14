import { config } from '~/core/config'
import log from '~/core/logger'
import { LLMService } from '~/shared/llm/llmService'
import { createNarrationPhases, type NarrativeChunk } from './phases'
import { narrationBatches } from './batches'
import { formatPriorPanelsBlock, type VisionPanelFacts } from '../prompts/continuity'
import { buildNarrationPrompt, formatResolvedCastFromStore, formatSeriesContext } from '../prompts/narration'
import { getNarrationSampling, seriesNarrator, validateNarrationPerson } from '../prompts/personality'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE, getLanguage } from '~/shared/language'
import { splitSentences } from '~/shared/language/text'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import * as chapterTagsRepo from '~/shared/db/repository/chapterTags'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import { collectTags, groupLabels, parseTags, renderTags, type TagValue } from '../tags'
import { TEXT_ONLY_MODEL } from '~/shared/db/repository/visionResults'
import * as storyMemory from '../memory/storyMemory'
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
export function continuityHint(spokenSoFar: string[]): string {
  const tail = splitSentences(spokenSoFar.join(' '), getLanguage(DEFAULT_LANGUAGE))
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

/** A chapter's vision facts in panel order, and which panels are text-only. The stage and the style preview read the same. */
export function loadPanelFacts(
  chapterId: number,
  panels: ReturnType<typeof panelsRepo.listPanelsByChapter>,
): { panelFacts: VisionPanelFacts[]; textOnly: Set<number> } {
  const visionRows = visionResultsRepo.listLatestVisionResultsByChapter(chapterId)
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
  return { panelFacts, textOnly }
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

  const { panelFacts, textOnly } = loadPanelFacts(ctx.chapterId, panels)

  if (panelFacts.length === 0) {
    throw new Error(`No vision results found for chapter #${ctx.chapterNumber}; run vision first.`)
  }

  const available = new Set(panelFacts.map((f) => f.panelId))
  const missing = panels.filter((p) => !available.has(p.panelIndex))
  if (missing.length) throw new Error(`Missing vision results for ${missing.length} panel(s); finish vision before narrating.`)

  console.log(`[Narration Stage] Found ${panelFacts.length} panel facts from vision stage`)

  const series = seriesRepo.getSeries(ctx.seriesSlug)
  const { mode: personalityMode, customStyle } = seriesNarrator(series)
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

  const narrationPhases = createNarrationPhases({ narrate: narrateLlm, tag: tagLlm }, ctx.signal, {
    log: (message) => log.info(message),
  })

  const characterRows = castRepo.listCastMembersBySeries(ctx.seriesSlug)
  const resolvedCast = formatResolvedCastFromStore(characterRows)

  const masterChunks: NarrativeChunk[] = []
  const batches = narrationBatches(panelFacts, textOnly, config.narrationBatchSize)
  const memoryContext = storyMemory.getNarrationContext(ctx.seriesSlug, ctx.chapterNumber)

  // Seeded from the previous chapter's last lines so the first batch still sees where it left off; every batch
  // after that appends its own prose (see continuityHint).
  const spokenSoFar = storyMemory.lastLinesBefore(ctx.seriesSlug, ctx.chapterNumber)

  // Progress: `tagged` is the only count that means a panel is FINISHED.
  // Narrated-but-not-yet-attributed panels get half credit so the bar still
  // moves during the long narrate call instead of sitting still for minutes.
  // Both counters only ever increase, so the bar cannot run backwards.

  const skipped = totalPanels - batches.reduce((count, batch) => count + batch.length, 0)
  let narrated = skipped
  let tagged = skipped
  const reportProgress = (note: string) => {
    const done = Math.min(totalPanels, tagged + Math.floor((narrated - tagged) / 2))
    ctx.onProgress?.(done, totalPanels, `${done}/${totalPanels} panels — ${note}`)
  }

  // tag(N) is left in flight while narrate(N+1) runs; `pending` holds it until
  // the next iteration collects it. Only one attribution call runs alongside the next prose call.
  let pending: {
    promise: Promise<{ chunks: NarrativeChunk[] }>
    panels: number
  } | null = null
  const collectPending = async () => {
    if (!pending) return
    const { promise, panels } = pending
    pending = null
    const { chunks } = await promise
    console.log(`[Narration Stage] Generated ${chunks.length} narration chunks for batch`)
    masterChunks.push(...chunks)
    tagged += panels
    reportProgress('attributed')
  }

  for (const [batchIndex, batchFacts] of batches.entries()) {
    ctx.signal.throwIfAborted()
    const meaningful = batchFacts.filter((pf) => pf.isMeaningful)
    const assignable = meaningful.filter((pf) => !textOnly.has(pf.panelId))

    console.log(
      `[Narration Stage] Processing batch ${batchIndex + 1}/${batches.length} (panels ${batchFacts[0].panelId} to ${batchFacts[batchFacts.length - 1].panelId})`,
    )

    const priorPanelsBlock = formatPriorPanelsBlock(panelFacts, meaningful[0].panelId)
    const isChapterOpen = meaningful[0].panelId === 1

    const batchPanelDbIds = meaningful.map((pf) => panelIndexToDbId.get(pf.panelId)).filter((id): id is number => id !== undefined)
    // Only the characters castId actually detected on THIS batch's panels — a
    // 15-character series was otherwise paying for ~13 irrelevant bios per call.
    const batchCharacters = castRepo.listCastMembersOnPanels(ctx.seriesSlug, batchPanelDbIds)
    const characterCards = storyMemory.characterCards(ctx.seriesSlug, batchCharacters, ctx.chapterNumber)
    const characterContext = characterCards ? `## Known Characters\n${characterCards}` : ''

    const { system, user: prompt } = buildNarrationPrompt(memoryContext, characterContext, meaningful, {
      wordsPerPanel: config.narrationWordsPerPanel,
      seriesContext: formatSeriesContext(series, ctx.chapterNumber),
      resolvedCastContext: resolvedCast,
      continuityHint: continuityHint(spokenSoFar),
      personalityMode,
      customStyle,
      narrationPerson,
      isChapterOpen,
      priorPanelsBlock,
    })

    const narratedText = await narrationPhases.narrate({ prompt, system })
    const words = narratedText.split(/\s+/).length
    log.info(
      `[Narration Stage] Batch ${batchIndex + 1}: ${words} words (target ${Math.round(meaningful.length * config.narrationWordsPerPanel)}).`,
    )
    spokenSoFar.push(narratedText)
    narrated += batchFacts.length
    reportProgress('narrated')

    // Collect the PREVIOUS batch's tag — by now it has been running for the
    // whole of this batch's narrate call, so this usually returns immediately.
    await collectPending()

    pending = {
      promise: narrationPhases.tag({
        narratedText,
        expectedIds: assignable.map((pf) => pf.panelId),
        panelFacts: assignable,
      }),
      panels: batchFacts.length,
    }
    // Observe rejection immediately while the next narration call is running.
    void pending.promise.catch(() => {})
  }
  await collectPending()

  ctx.signal.throwIfAborted()
  const finalChunks = masterChunks.sort((a, b) => a.panelId - b.panelId)
  if (new Set(finalChunks.map((c) => c.panelId)).size !== finalChunks.length) {
    throw new Error('Duplicate narration panels; nothing was saved.')
  }

  // The chapter's name tags. castResolve decides the open ones next (pipeline/run.ts) and the text is rendered
  // again then. A `#N` whose group is already decided starts decided — a re-run must not re-ask what a person
  // answered — and one matching no group (a typo) is kept without a face: it renders as its description.
  const groupByLabel = chapterGroupsByLabel(ctx.chapterId)
  const tags = collectTags(finalChunks.map((c) => c.narration))
  const tagRows = [...tags].map(([tag, description]) => {
    const group = groupByLabel.get(tag)
    const name = group?.status === 'named' && group.castMemberId ? (castRepo.getCastMember(group.castMemberId)?.name ?? null) : null
    return {
      tag,
      description,
      faceGroupId: group?.id ?? null,
      status: name ? ('named' as const) : group?.status === 'ignored' ? ('nameless' as const) : ('open' as const),
      name,
      resolvedBy: group?.resolvedBy ?? null,
    }
  })
  const decidedNames = new Map(tagRows.map((t) => [t.tag, t.name]))
  const describe = (id: string) => ({ name: decidedNames.get(id), description: tags.get(id) })
  if (tags.size > 0) console.log(`[Narration Stage] ${tags.size} name tag(s): ${[...tags.keys()].join(', ')}`)

  // One write for the whole chapter: anything this run did NOT narrate must not
  // keep the previous run's line (see replaceChapterNarration).
  narrationResultsRepo.replaceChapterNarration(
    ctx.chapterId,
    DEFAULT_LANGUAGE,
    finalChunks.flatMap((chunk) => {
      const panelDbId = panelIndexToDbId.get(chunk.panelId)
      if (!panelDbId) return []
      const hasTags = parseTags(chunk.narration).length > 0
      return [
        {
          panelId: panelDbId,
          text: hasTags ? renderTags(chunk.narration, describe) : chunk.narration,
          template: hasTags ? chunk.narration : null,
          emotion: chunk.emotion,
          intensity: chunk.intensity,
          // Dead column: video reads audio_results.durationSeconds, never this. See schema.ts.
          duration: null,
          voiceSpeed: null,
          voiceTension: null,
          voicePause: null,
          exaggeration: null,
          delivery: null,
          openHook: null,
          resolvedHook: null,
        },
      ]
    }),
    tagRows,
  )

  console.log(`[Narration Stage] Completed narration stage for ${ctx.seriesSlug} #${ctx.chapterNumber}`)
}

/** The chapter's face groups by their chapter-local label (`#3`) — the number vision saw on the face. */
function chapterGroupsByLabel(chapterId: number) {
  const groups = faceGroupsRepo.listByChapter(chapterId).map(({ group }) => group)
  const labels = groupLabels(groups.map((g) => g.id))
  return new Map(groups.map((g) => [labels.get(g.id)!, g]))
}

/** How a chapter's tags render now: decided names, else descriptions. */
export function chapterTagLookup(chapterId: number): (id: string) => TagValue | undefined {
  const tags = new Map(chapterTagsRepo.listByChapter(chapterId).map((t) => [t.tag, t]))
  return (id) => {
    const t = tags.get(id)
    return t && { name: t.status === 'named' ? t.name : null, description: t.description }
  }
}

/**
 * Re-renders a chapter's narration text from its templates and the current tag decisions. Returns how many
 * panels' text changed. A panel with no template (no tags, or a hand edit) is left alone.
 */
export function renderChapterNarration(chapterId: number): number {
  const lookup = chapterTagLookup(chapterId)
  const changed = narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId, DEFAULT_LANGUAGE).flatMap((row) => {
    if (!row.template) return []
    const text = renderTags(row.template, lookup)
    return text === row.text ? [] : [{ id: row.id, text }]
  })
  narrationResultsRepo.updateTexts(changed)
  return changed.length
}

/**
 * Writes what later chapters remember of this one (storyMemory.finalizeChapter), from RENDERED text. Runs after
 * castResolve (pipeline/run.ts), so a name the resolver found is in it, and again when a person answers a name
 * question: every row is this chapter's own, so the re-run simply replaces them.
 */
export async function finalizeNarrationMemory(
  ctx: Pick<StageRunContext, 'chapterId' | 'seriesSlug' | 'chapterNumber' | 'signal'>,
): Promise<void> {
  const rows = narrationResultsRepo
    .listLatestNarrationResultsByChapter(ctx.chapterId, DEFAULT_LANGUAGE)
    .sort((a, b) => a.panelIndex - b.panelIndex)
  if (rows.length === 0) return
  console.log(`[Narration Stage] Finalizing chapter story memory...`)
  // The schema-capable general slot, as before: summarising needs no creative sampling.
  const llm = new LLMService({ slot: 'general', signal: ctx.signal, label: 'summary' })
  await storyMemory.finalizeChapter(
    llm,
    ctx.seriesSlug,
    ctx.chapterId,
    ctx.chapterNumber,
    rows.map((r) => ({ panelId: r.panelIndex, narration: r.text })),
    ctx.signal,
  )
}
