import { config } from '~/core/config'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as storyStateRepo from '~/shared/db/repository/storyState'
import type { CharacterRow } from '~/shared/db/schema'
import type { LLMService } from '~/shared/llm/llmService'
import { buildCompressionPrompt } from './prompts/compression'

/**
 * Ported from `app/memory/store.py`'s `MemoryStore` — only the narration-
 * relevant surface (character cards, total/chapter summaries, open hooks,
 * recent chunks, finalize_chapter). As plain functions over the existing
 * `storyState`/`chapterSummaries`/`characters` repositories rather than a
 * class facade, matching this codebase's repository-module convention
 * (jobs.ts, chapters.ts, ... are all function modules, not classes).
 *
 * Python keys chapter summaries by chapter *number*; here `chapter_summaries`
 * is keyed by `chapterId`, so lookups resolve chapter number -> row via
 * `chapters.getChapterByNumber` first.
 */

const CHAPTER_SUMMARY_TYPE = 'story'

/**
 * Formats character bios for the narration prompt's "## Known Characters"
 * block. Pure formatting over rows the caller already has — narration.ts
 * passes a per-batch-filtered subset (only characters actually named in
 * that batch's panels) rather than the full cast every time; a 15-character
 * series was paying for ~13 irrelevant bios on nearly every call otherwise.
 */
export function formatCharacterCards(rows: CharacterRow[]): string {
  const cards = rows.map((r) => {
    const desc = (r.description || 'appearance not yet described').trim()
    return `${r.name.toUpperCase()}: ${desc}`
  })
  return cards.join('\n\n')
}

function getChapterSummaryText(seriesSlug: string, chapterNumber: number): string {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) return ''
  const row = chapterSummariesRepo.getLatestChapterSummary(chapter.id, CHAPTER_SUMMARY_TYPE)
  return row?.text ?? ''
}

export function getRecentChunks(seriesSlug: string): Record<string, unknown>[] {
  return storyStateRepo.getStoryState(seriesSlug).recentChunks
}

/** Ported from `MemoryStore.get_narration_context`. */
export function getNarrationContext(seriesSlug: string, chapterNumber: number): string {
  const state = storyStateRepo.getStoryState(seriesSlug)
  const parts = [
    '## Memory Context',
    '',
    `### Total Story Summary\n${state.totalSummary || 'This is the beginning.'}`,
    '',
  ]

  const prior: string[] = []
  for (const prev of [chapterNumber - 2, chapterNumber - 1]) {
    if (prev < 1) continue
    const s = getChapterSummaryText(seriesSlug, prev)
    if (s) prior.push(`Chapter ${prev}: ${s}`)
  }
  if (prior.length > 0) {
    parts.push('### Previous Chapter Summaries')
    parts.push(...prior)
    parts.push('')
  }

  if (state.openHooks.length > 0) {
    parts.push('### Open Story Threads')
    parts.push(...state.openHooks.map((h) => `- ${h}`))
  }

  return parts.join('\n')
}

export function addOpenHook(seriesSlug: string, hook: string): void {
  if (!hook) return
  const state = storyStateRepo.getStoryState(seriesSlug)
  if (!state.openHooks.includes(hook)) {
    storyStateRepo.putStoryState(seriesSlug, { ...state, openHooks: [...state.openHooks, hook] })
  }
}

export function resolveHook(seriesSlug: string, resolvedText: string): void {
  if (!resolvedText) return
  const needle = resolvedText.toLowerCase()
  const state = storyStateRepo.getStoryState(seriesSlug)
  storyStateRepo.putStoryState(seriesSlug, {
    ...state,
    openHooks: state.openHooks.filter((h) => !h.toLowerCase().includes(needle)),
  })
}

export function appendRecentChunk(seriesSlug: string, chunk: Record<string, unknown>): void {
  const state = storyStateRepo.getStoryState(seriesSlug)
  const recentChunks = [...state.recentChunks, chunk].slice(-config.recentWindow)
  storyStateRepo.putStoryState(seriesSlug, { ...state, recentChunks })
}

/**
 * Ported from `MemoryStore.finalize_chapter` — non-fatal by design (Python
 * swallows the exception and just logs); a summarization failure must never
 * fail the narration stage after real narration was already written.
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
    const newTotal = (
      await llm.generate(buildCompressionPrompt(state.totalSummary, chapterSummary))
    ).trim()
    if (newTotal) {
      storyStateRepo.putStoryState(seriesSlug, { ...state, totalSummary: newTotal })
    }
  } catch (err) {
    console.warn(`[narration] Chapter summary failed for chapter ${chapterNumber}:`, err)
  }
}
