import { config } from '~/core/config'
import log from '~/core/logger'
import { LLMService } from '~/shared/llm/llmService'
import { createNarrationGraph, type NarrationGraphResult, type NarrativeChunk } from './graph'
import { formatPriorPanelsBlock, type VisionPanelFacts } from './prompts/continuity'
import { buildNarrationPrompt, dropRepeatedOpening, formatResolvedCastFromStore, formatSeriesContext } from './prompts/narration'
import { getNarrationSampling, validateMode, validateNarrationPerson } from './prompts/personality'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import * as chapterTagsRepo from '~/shared/db/repository/chapterTags'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import { collectTags, groupLabels, parseTags, renderTags, type TagValue } from './tags'
import { TEXT_ONLY_MODEL } from '~/shared/db/repository/visionResults'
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

/**
 * The open story threads as the tag pass sees them during THIS chapter: the stored ones plus what earlier
 * batches opened or closed. Kept in memory, not written: story memory is written once, from the rendered text,
 * after the chapter's name tags are decided (finalizeNarrationMemory) — so nothing leaves the chapter with a
 * `{#3}` in it.
 */
function applyHooks(hooks: string[], chunks: NarrativeChunk[]): string[] {
  let out = hooks
  for (const chunk of chunks) {
    if (chunk.openHook && !out.includes(chunk.openHook)) out = [...out, chunk.openHook]
    if (chunk.resolvedHook) {
      const needle = chunk.resolvedHook.toLowerCase()
      out = out.filter((h) => !h.toLowerCase().includes(needle))
    }
  }
  return out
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

  const lostBatches: string[] = []
  const narrationGraph = createNarrationGraph({ narrate: narrateLlm, tag: tagLlm }, ctx.signal, {
    // Plain console.log only reaches whichever terminal spawned the process —
    // the real logger writes to userData/logs/main.log too, so narrate/tag
    // output is inspectable after the fact regardless of who started the app.
    logger: {
      log: (m) => log.info(m),
      // The graph swallows a failed narrate or tag (its warnings are only these two) so one bad batch
      // cannot throw out of a concurrent pair. The stage decides what a lost batch costs: see failIfLost.
      warn: (m) => {
        lostBatches.push(m)
        log.warn(m)
      },
    },
  })
  /**
   * A lost batch is a hole in the video, and it used to be silent: a chapter whose every tag call
   * hit a spent quota "completed", replaced its narration with nothing, and the run reported
   * success with no video. So the stage stops at the first one, before the next paid call, and
   * before anything is written: the previous run's narration stays.
   */
  const failIfLost = () => {
    if (lostBatches.length === 0) return
    throw new Error(`Narration stopped: a batch was lost and nothing was saved. ${lostBatches[0].replace(/^\[Narration Stage\]\s*/, '')}`)
  }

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
  let openHooks = storyMemory.getOpenHooks(ctx.seriesSlug)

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
    openHooks = applyHooks(openHooks, chunks)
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
      })

      const narratedText = dropRepeatedOpening(await narrationGraph.narrate({ prompt }), spokenSoFar)
      failIfLost()
      if (narratedText.trim()) spokenSoFar.push(narratedText.trim())
      narrated += batchFacts.length
      reportProgress('narrated')

      // Collect the PREVIOUS batch's tag — by now it has been running for the
      // whole of this batch's narrate call, so this usually returns immediately.
      await collectPending()
      failIfLost()

      pending = {
        promise: narrationGraph.tag({
          narratedText,
          expectedIds: assignable.map((pf) => pf.panelId),
          openHooks,
          panelFacts: assignable,
        }),
        panels: batchFacts.length,
      }
    }
    await collectPending()
    failIfLost()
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

  // The chapter's name tags. castResolve decides the open ones next (pipeline/run.ts) and the text is rendered
  // again then. A `#N` whose group is already decided starts decided — a re-run must not re-ask what a person
  // answered — and one matching no group (a typo) is kept without a face: it renders as its description.
  const groupByLabel = chapterGroupsByLabel(ctx.chapterId)
  const tags = collectTags(finalChunks.flatMap((c) => [c.narration, c.openHook ?? '', c.resolvedHook ?? '']))
  chapterTagsRepo.replaceForChapter(
    ctx.chapterId,
    [...tags].map(([tag, description]) => {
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
    }),
  )
  const decidedNames = new Map(chapterTagsRepo.listByChapter(ctx.chapterId).map((t) => [t.tag, t.name]))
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
          voiceSpeed: chunk.voiceSpeed,
          voiceTension: chunk.voiceTension,
          voicePause: chunk.voicePause,
          exaggeration: null,
          delivery: null,
          // Kept with their tags; finalizeNarrationMemory renders them once the names are known.
          openHook: chunk.openHook,
          resolvedHook: chunk.resolvedHook,
        },
      ]
    }),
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
function chapterTagLookup(chapterId: number): (id: string) => TagValue | undefined {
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
 * Writes what leaves the chapter — recent lines, open threads, the chapter summary — from RENDERED text.
 * Runs after castResolve (pipeline/run.ts), so a name the resolver found is in the summary, and again with
 * `summaryOnly` when a person answers a name question: the summary is replaced (latest row wins), while the
 * recent lines and threads keep the description — they only seed the next chapter's opening batch.
 */
export async function finalizeNarrationMemory(
  ctx: Pick<StageRunContext, 'chapterId' | 'seriesSlug' | 'chapterNumber' | 'signal'>,
  options: { summaryOnly?: boolean } = {},
): Promise<void> {
  const rows = narrationResultsRepo
    .listLatestNarrationResultsByChapter(ctx.chapterId, DEFAULT_LANGUAGE)
    .sort((a, b) => a.panelIndex - b.panelIndex)
  if (rows.length === 0) return
  const lookup = chapterTagLookup(ctx.chapterId)
  const render = (s: string | null) => (s ? renderTags(s, lookup) : null)

  if (!options.summaryOnly) {
    for (const row of rows) {
      const openHook = render(row.openHook)
      const resolvedHook = render(row.resolvedHook)
      if (row.text.trim()) {
        storyMemory.appendRecentChunk(ctx.seriesSlug, {
          panelId: row.panelIndex,
          narration: row.text,
          emotion: row.emotion,
          intensity: row.intensity,
          openHook,
          resolvedHook,
        })
      }
      if (openHook) storyMemory.addOpenHook(ctx.seriesSlug, openHook)
      if (resolvedHook) storyMemory.resolveHook(ctx.seriesSlug, resolvedHook)
    }
  }

  console.log(`[Narration Stage] Finalizing chapter story memory...`)
  // The schema-capable general slot, as before: summarising needs no creative sampling.
  const llm = new LLMService({ slot: 'general', signal: ctx.signal, label: 'summary' })
  await storyMemory.finalizeChapter(
    llm,
    ctx.seriesSlug,
    ctx.chapterId,
    ctx.chapterNumber,
    rows.map((r) => ({ panelId: r.panelIndex, narration: r.text })),
  )
}
