import { config } from '~/core/config'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as storyStateRepo from '~/shared/db/repository/storyState'
import type { RecentChunk } from '~/shared/db/repository/storyState'
import type { CastMember } from '~/shared/db/schema'
import type { LLMService } from '~/shared/llm/llmService'
import { buildCompressionPrompt } from './prompts/compression'

/**
 * The narrator's memory: character cards, total/chapter summaries, open hooks,
 * recent chunks. Formatting and policy only — all querying lives in the
 * storyState/chapterSummaries repositories.
 */

const CHAPTER_SUMMARY_TYPE = chapterSummariesRepo.STORY_SUMMARY

/**
 * Formats character bios for the narration prompt's "## Known Characters"
 * block. Pure formatting over rows the caller already has — narration.ts
 * passes a per-batch-filtered subset (only characters actually named in
 * that batch's panels) rather than the full cast every time; a 15-character
 * series was paying for ~13 irrelevant bios on nearly every call otherwise.
 */
export function formatCharacterCards(rows: CastMember[]): string {
  const cards = rows.map((r) => {
    const desc = (r.description || 'appearance not yet described').trim()
    return `${r.name.toUpperCase()}: ${desc}`
  })
  return cards.join('\n\n')
}

export function getRecentChunks(seriesSlug: string): RecentChunk[] {
  return storyStateRepo.getStoryState(seriesSlug).recentChunks
}

/** For graph.ts's `tag` node — the flat list, not the formatted prose block getNarrationContext builds. */
export function getOpenHooks(seriesSlug: string): string[] {
  return storyStateRepo.getStoryState(seriesSlug).openHooks
}

/**
 * Tiered memory: the last K chapters (`config.narrationMemoryTierChapters`) are
 * read in full detail here; anything older survives only as the compressed
 * `totalSummary`. `finalizeChapter` below is what folds a chapter out of this
 * window.
 */
export function getNarrationContext(seriesSlug: string, chapterNumber: number): string {
  const state = storyStateRepo.getStoryState(seriesSlug)
  const parts = [
    '## Memory Context',
    '',
    `### Total Story Summary\n${state.totalSummary || 'This is the beginning.'}`,
    '',
  ]

  const from = Math.max(1, chapterNumber - config.narrationMemoryTierChapters)
  const to = chapterNumber - 1
  if (to >= from) {
    const prior = chapterSummariesRepo
      .listLatestBySeries(seriesSlug, CHAPTER_SUMMARY_TYPE, from, to)
      .map((r) => `Chapter ${r.chapterNumber}: ${r.text}`)
    if (prior.length > 0) {
      parts.push('### Previous Chapter Summaries')
      parts.push(...prior)
      parts.push('')
    }
  }

  if (state.openHooks.length > 0) {
    parts.push('### Open Story Threads')
    parts.push(...state.openHooks.map((h) => `- ${h}`))
  }

  return parts.join('\n')
}

export function addOpenHook(seriesSlug: string, hook: string): void {
  if (!hook) return
  storyStateRepo.updateStoryState(seriesSlug, (s) =>
    s.openHooks.includes(hook) ? s : { ...s, openHooks: [...s.openHooks, hook] },
  )
}

export function resolveHook(seriesSlug: string, resolvedText: string): void {
  if (!resolvedText) return
  const needle = resolvedText.toLowerCase()
  storyStateRepo.updateStoryState(seriesSlug, (s) => ({
    ...s,
    openHooks: s.openHooks.filter((h) => !h.toLowerCase().includes(needle)),
  }))
}

export function appendRecentChunk(seriesSlug: string, chunk: RecentChunk): void {
  storyStateRepo.updateStoryState(seriesSlug, (s) => ({
    ...s,
    recentChunks: [...s.recentChunks, chunk].slice(-config.recentWindow),
  }))
}

/**
 * Stores this chapter's summary in FULL detail (getNarrationContext reads it
 * verbatim for the next K chapters), and folds only a chapter falling OUT of
 * that window into `totalSummary`, once, with `foldedThroughChapter` as the
 * cursor. Compressing every chapter on completion instead would destroy detail
 * on contact — chapter N+1 would only ever see 2-3 sentences of chapter N.
 *
 * Non-fatal by design: a summarization failure must never fail the narration
 * stage after real narration was already written.
 */
export async function finalizeChapter(
  llm: LLMService,
  seriesSlug: string,
  chapterId: number,
  chapterNumber: number,
  narrations: { panelId: number; narration: string }[],
): Promise<void> {
  if (narrations.length === 0) return
  const chapterText = narrations
    .map((c) => `Panel ${c.panelId}: ${c.narration || ''}`)
    .join('\n')
  try {
    const chapterSummary = (
      await llm.generate(`Summarize this manga chapter in 3-5 sentences. Plain text only.\n\n${chapterText}`)
    ).trim()
    if (!chapterSummary) return

    chapterSummariesRepo.insertChapterSummary({
      chapterId,
      type: CHAPTER_SUMMARY_TYPE,
      text: chapterSummary,
    })

    const state = storyStateRepo.getStoryState(seriesSlug)
    const foldTarget = chapterNumber - config.narrationMemoryTierChapters
    if (foldTarget < 1 || foldTarget <= state.foldedThroughChapter) return

    const foldedText = chapterSummariesRepo.getLatestByChapterNumber(
      seriesSlug,
      foldTarget,
      CHAPTER_SUMMARY_TYPE,
    )
    if (!foldedText) return // that chapter was never summarized (gap in the run) — nothing to fold yet

    const newTotal = (await llm.generate(buildCompressionPrompt(state.totalSummary, foldedText))).trim()
    if (newTotal) {
      storyStateRepo.putStoryState(seriesSlug, { ...state, totalSummary: newTotal, foldedThroughChapter: foldTarget })
    }
  } catch (err) {
    console.warn(`[narration] Chapter summary failed for chapter ${chapterNumber}:`, err)
  }
}
