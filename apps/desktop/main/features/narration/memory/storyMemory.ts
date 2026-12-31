import * as jobsRepo from '~/shared/db/repository/jobs'
import { assertNarrationEditable, withNarrationEdit } from '../editing/activity'
import { isCancelled, CancelledError } from '~/shared/cancel'
import { config } from '~/core/config'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as notesRepo from '~/shared/db/repository/characterNotes'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelsRepo from '~/shared/db/repository/panels'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import type { CastMember } from '~/shared/db/schema'
import { LLMService } from '~/shared/llm/llmService'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { firstSentence, formatCharacterCards, formatMemoryContext, parseThreads, RETURNING_AFTER } from './context'
import { applyCorrections, chapterEvidenceText } from './applyCorrections'
import { buildChapterMemoryPrompt, chapterMemorySchema, MAX_THREADS } from './prompt'

/**
 * The narrator's memory, read per chapter (plan 31): every older chapter's one line, the last few chapters'
 * summaries, the threads open at the chapter's start, and each character's note. All of it comes from rows of
 * chapters BEFORE the one being narrated, so nothing series-wide can be lost to a reset or leak from the future.
 * Formatting is memoryContext.ts; this file reads and writes the rows.
 */

const { STORY_SUMMARY, STORY_LINE, OPEN_THREADS } = chapterSummariesRepo

/** The memory section of chapter N's narration prompt. */
export function getNarrationContext(seriesSlug: string, chapterNumber: number): string {
  const before = (type: string) => chapterSummariesRepo.listLatestBySeries(seriesSlug, type, 0, chapterNumber - 1, true)
  return formatMemoryContext({
    chapterNumber,
    detailChapters: config.narrationMemoryTierChapters,
    summaries: before(STORY_SUMMARY),
    lines: before(STORY_LINE),
    threads: threadsAsOf(seriesSlug, chapterNumber),
  })
}

/** The open threads as the latest chapter before N left them. */
export function threadsAsOf(seriesSlug: string, chapterNumber: number): string[] {
  const rows = chapterSummariesRepo.listLatestBySeries(seriesSlug, OPEN_THREADS, 0, chapterNumber - 1, true)
  return parseThreads(rows.at(-1)?.text)
}

/** The last lines spoken in the chapter before N, so the first batch picks up where it left off. */
export function lastLinesBefore(seriesSlug: string, chapterNumber: number): string[] {
  const previous = chaptersRepo
    .listChaptersBySeries(seriesSlug)
    .filter((c) => c.chapterNumber < chapterNumber && c.kind === 'main')
    .sort((a, b) => b.chapterNumber - a.chapterNumber)[0]
  if (!previous) return []
  return narrationResultsRepo
    .listLatestNarrationResultsByChapter(previous.id, DEFAULT_LANGUAGE)
    .sort((a, b) => a.panelIndex - b.panelIndex)
    .map((r) => r.text.trim())
    .filter(Boolean)
    .slice(-config.recentWindow)
}

/**
 * The "## Known Characters" cards for the members castId found in one batch: appearance, their note as of chapter
 * N, and whether they are returning after RETURNING_AFTER+ chapters away. Callers pass only the batch's members, so
 * a 15-character series doesn't pay for 13 irrelevant cards on every call.
 */
export function characterCards(seriesSlug: string, members: CastMember[], chapterNumber: number): string {
  const notes = notesRepo.notesAsOf(
    members.map((m) => m.id),
    chapterNumber,
    chaptersRepo.fillerNumbers(seriesSlug),
  )
  const lastSeen = notesRepo.lastSeenBefore(
    seriesSlug,
    members.map((m) => m.name),
    chapterNumber,
  )
  return formatCharacterCards(
    members.map((m) => {
      const seen = lastSeen.get(m.name.toLowerCase())
      return {
        name: m.name,
        description: m.description,
        note: notes.get(m.id)?.note,
        returningFrom: seen !== undefined && chapterNumber - seen >= RETURNING_AFTER ? seen : null,
      }
    }),
  )
}

/**
 * The end-of-chapter memory: ONE structured call writes the chapter's summary, its line, the open threads and the
 * cast notes that changed. Run after castResolve (pipeline/run.ts), so names it found are in the text, and again
 * when a person answers a name question. Every row is keyed by this chapter, so a re-run replaces only its own.
 *
 * Non-fatal by design: a failed summary must never fail the narration stage after real narration was written.
 */
export async function finalizeChapter(
  llm: LLMService,
  seriesSlug: string,
  chapterId: number,
  chapterNumber: number,
  narrations: { panelId: number; narration: string }[],
  signal?: AbortSignal,
): Promise<boolean> {
  if (narrations.length === 0) return false
  try {
    const present = castRepo.listCastMembersOnPanels(
      seriesSlug,
      panelsRepo.listPanelsByChapter(chapterId).map((p) => p.id),
    )
    const notes = notesRepo.notesAsOf(
      present.map((m) => m.id),
      chapterNumber,
    )
    const memory = await llm.generateParsed(
      buildChapterMemoryPrompt({
        chapterNumber,
        narration: narrations.map((n) => `Panel ${n.panelId}: ${n.narration || ''}`).join('\n'),
        threads: threadsAsOf(seriesSlug, chapterNumber),
        cast: present.map((m) => ({ name: m.name, description: m.description, note: notes.get(m.id)?.note ?? null })),
      }),
      chapterMemorySchema,
    )

    signal?.throwIfAborted()
    const threads = memory.threads.map((t) => t.trim()).filter(Boolean)
    const byName = new Map(present.flatMap((m) => [m.name, ...castRepo.aliasesOf(m)].map((n) => [n.trim().toLowerCase(), m] as const)))
    const updated = new Map<number, string>()
    for (const { name, note } of memory.characterNotes) {
      const member = byName.get(name.trim().toLowerCase())
      if (!member) throw new Error(`Memory returned an unknown character: ${name}`)
      const text = note.trim()
      if (!text) throw new Error(`Memory returned an empty note for ${name}`)
      if (updated.has(member.id)) throw new Error(`Memory returned duplicate notes for ${member.name}`)
      updated.set(member.id, text)
    }
    chapterSummariesRepo.replaceChapterMemory(chapterId, {
      summary: memory.summary.trim(),
      line: memory.line.trim(),
      threads,
      notes: [...updated].map(([castMemberId, note]) => ({ castMemberId, note })),
    })
    try {
      applyCorrections(
        seriesSlug,
        chapterNumber,
        (memory.corrections ?? []).map((c) => ({
          member: c.member,
          description: c.description.trim() || null,
          name: c.name.trim() || null,
          evidence: c.evidence,
        })),
        chapterEvidenceText(chapterId),
        present.map((m) => m.id),
      )
    } catch (err) {
      console.warn(`[narration] Cast corrections failed for chapter ${chapterNumber}:`, err)
    }
    const changed = updated.size
    console.log(`[narration] Chapter ${chapterNumber} memory: summary, line, ${threads.length} threads, ${changed} character notes`)
    return true
  } catch (err) {
    if (signal?.aborted || isCancelled(err)) throw err
    console.warn(`[narration] Chapter memory failed for chapter ${chapterNumber}:`, err)
    return false
  }
}

interface RebuildStatus {
  seriesSlug: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  done: number
  total: number
  failed: number[]
  unattempted: number[]
  error?: string
}
let rebuilding: RebuildStatus | null = null
let rebuildController: AbortController | null = null

export function rebuildStatus(): RebuildStatus | null {
  return rebuilding && { ...rebuilding, failed: [...rebuilding.failed], unattempted: [...rebuilding.unattempted] }
}

export function cancelMemoryRebuild(): void {
  rebuildController?.abort(new CancelledError())
}

/** Rebuild sequentially; stop on failure rather than deriving later memory from a mixed snapshot. */
export async function rebuildMemory(seriesSlug: string): Promise<RebuildStatus> {
  if (rebuilding?.status === 'running') throw new Error(`Already rebuilding memory for ${rebuilding.seriesSlug}`)
  return withNarrationEdit(seriesSlug, async () => {
    const chapters = chaptersRepo
      .listChaptersBySeries(seriesSlug)
      .sort((a, b) => a.chapterNumber - b.chapterNumber)
      .map((chapter) => ({ chapter, rows: narrationResultsRepo.listLatestNarrationResultsByChapter(chapter.id, DEFAULT_LANGUAGE) }))
      .filter((c) => c.rows.some((row) => row.text.trim()))
    const state: RebuildStatus = {
      seriesSlug,
      status: 'running',
      done: 0,
      total: chapters.length,
      failed: [],
      unattempted: chapters.map((c) => c.chapter.chapterNumber),
    }
    const job = jobsRepo.createJob({ type: 'narration', entityType: 'series', entityId: seriesSlug })
    jobsRepo.markRunning(job.id)
    rebuilding = state
    const controller = new AbortController()
    rebuildController = controller
    try {
      const llm = new LLMService({ slot: 'general', label: 'summary', signal: controller.signal })
      for (const { chapter, rows } of chapters) {
        controller.signal.throwIfAborted()
        state.unattempted.shift()
        state.done++
        const ok = await withUsageScope({ seriesSlug, chapterNumber: chapter.chapterNumber, stage: 'narration' }, () =>
          finalizeChapter(
            llm,
            seriesSlug,
            chapter.id,
            chapter.chapterNumber,
            rows.map((r) => ({ panelId: r.panelIndex, narration: r.text })),
            controller.signal,
          ),
        )
        if (!ok) {
          state.failed.push(chapter.chapterNumber)
          throw new Error(`Memory rebuild failed at chapter ${chapter.chapterNumber}; later chapters were not attempted.`)
        }
      }
      state.status = 'done'
      jobsRepo.markDone(job.id)
    } catch (err) {
      state.status = controller.signal.aborted ? 'cancelled' : 'failed'
      state.error = err instanceof Error ? err.message : String(err)
      if (controller.signal.aborted) jobsRepo.markCancelled(job.id)
      else jobsRepo.markFailed(job.id, state.error)
    } finally {
      rebuildController = null
    }
    return { ...state, failed: [...state.failed], unattempted: [...state.unattempted] }
  })
}

const LATEST = Number.MAX_SAFE_INTEGER

/**
 * What the narrator will remember going into the next chapter, for the Narration tab and the MCP tools: every
 * chapter's line (`standIn` when it is still the first sentence of an older summary), the open threads, and each
 * cast member's current note.
 */
export function memoryForUi(seriesSlug: string) {
  const all = (type: string) => chapterSummariesRepo.listLatestBySeries(seriesSlug, type, 0, LATEST)
  const lines = new Map(all(STORY_LINE).map((l) => [l.chapterNumber, l.text]))
  const summaries = all(STORY_SUMMARY)
  const threadRows = all(OPEN_THREADS)
  const members = castRepo.listCastMembersBySeries(seriesSlug)
  const notes = notesRepo.notesAsOf(
    members.map((m) => m.id),
    LATEST,
  )
  return {
    lines: summaries.map((s) => ({
      chapterNumber: s.chapterNumber,
      line: lines.get(s.chapterNumber) ?? firstSentence(s.text),
      standIn: !lines.has(s.chapterNumber),
    })),
    threads: { chapterNumber: threadRows.at(-1)?.chapterNumber ?? null, items: parseThreads(threadRows.at(-1)?.text) },
    notes: members
      .filter((m) => notes.has(m.id))
      .map((m) => ({ castMemberId: m.id, name: m.name, chapterNumber: notes.get(m.id)!.chapterNumber, note: notes.get(m.id)!.note })),
  }
}

function requireChapter(seriesSlug: string, chapterNumber: number) {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`No chapter ${chapterNumber} in ${seriesSlug}`)
  return chapter
}

/** The latest chapter with a summary: where a hand edit to the threads or a note takes effect from. */
function latestSummarized(seriesSlug: string) {
  const last = chapterSummariesRepo.listLatestBySeries(seriesSlug, STORY_SUMMARY, 0, LATEST).at(-1)
  if (!last) throw new Error('Nothing to edit yet: narrate a chapter first')
  return requireChapter(seriesSlug, last.chapterNumber)
}

/** A person's edit of a chapter's line. A re-narration of that chapter writes its own line over it. */
export function editLine(seriesSlug: string, chapterNumber: number, line: string): void {
  assertNarrationEditable(seriesSlug)
  const text = line.trim()
  if (!text) throw new Error('A chapter line cannot be empty')
  const chapterId = requireChapter(seriesSlug, chapterNumber).id
  chapterSummariesRepo.insertChapterSummary({ chapterId, type: STORY_LINE, text })
  // A chapter whose memory call failed has no summary row; the hand-written line stands in for it.
  if (!chapterSummariesRepo.getLatestChapterSummary(chapterId, STORY_SUMMARY)) {
    chapterSummariesRepo.insertChapterSummary({ chapterId, type: STORY_SUMMARY, text })
  }
}

/** Replaces the open threads the next chapter starts from (stored on the latest summarized chapter). */
export function editThreads(seriesSlug: string, threads: string[]): void {
  assertNarrationEditable(seriesSlug)
  const items = threads.map((t) => t.trim()).filter(Boolean)
  if (items.length > MAX_THREADS) throw new Error(`At most ${MAX_THREADS} open threads`)
  chapterSummariesRepo.insertChapterSummary({ chapterId: latestSummarized(seriesSlug).id, type: OPEN_THREADS, text: JSON.stringify(items) })
}

/** A person's edit of a member's note, in effect from the chapter after the latest summarized one. */
export function editNote(seriesSlug: string, castMemberId: number, note: string): void {
  assertNarrationEditable(seriesSlug)
  const member = castRepo.getCastMember(castMemberId)
  if (!member || member.seriesSlug !== seriesSlug) throw new Error(`No cast member ${castMemberId} in ${seriesSlug}`)
  const text = note.trim()
  if (!text) throw new Error('A character note cannot be empty')
  notesRepo.setNote(castMemberId, latestSummarized(seriesSlug).chapterNumber, text)
}
