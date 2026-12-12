import { observable } from '@trpc/server/observable'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import { requireSignedIn } from '~/features/account/session'
import { requireModelsReady } from '~/features/models/store'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as seriesRepo from '~/shared/db/repository/series'
import { clearDownstreamOutputs } from '~/features/library/chapterMaintenance'
import {
  cancelRun,
  findActiveRunForChapter,
  getRunStatus,
  listActiveRuns,
  onPipelineEvent,
  startCastIdRefresh,
  startChapterRun,
  startChunkRun,
  type PipelineEvent,
} from '../jobRunner'
import { CHAPTER_STAGES, OPTIONAL_STAGES, STAGE_ORDER, stageEnabled, type ChapterStage } from '../types'

/** Latest job row per stage, in `CHAPTER_STAGES` (so `chunk` shows up too). */
function getChapterStageStatus(seriesSlug: string, chapterNumber: number) {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${seriesSlug} #${chapterNumber}` })
  }
  const jobs = jobsRepo.listLatestJobsForEntity('chapter', String(chapter.id), [...CHAPTER_STAGES])
  const byType = new Map(jobs.map((job) => [job.type, job]))
  // A stage this series switched off is simply not listed: that is how the renderer knows to hide it.
  const series = seriesRepo.getSeries(seriesSlug)
  return CHAPTER_STAGES.filter((stage) => stageEnabled(stage, series)).map((stage) => {
    const job = byType.get(stage)
    return {
      stage,
      status: job?.status ?? 'pending',
      startedAt: job?.startedAt ?? null,
      finishedAt: job?.finishedAt ?? null,
      error: job?.error ?? null,
    }
  })
}

export const pipelineRouter = router({
  // Starts vision→narration→tts→video in the background; returns immediately
  // with a runId. Thin wrapper over `runChapterPipeline` — the
  // actual sequencing/resume logic lives there, this just backgrounds it and
  // gives the caller something to cancel/subscribe to.
  run: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        chapterNumber: z.number(),
        fromStage: z.enum([...STAGE_ORDER]).optional(),
        /** A person's go-ahead to run a chapter while an earlier main chapter has no narration (the order gate). */
        override: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) => {
      requireSignedIn()
      requireModelsReady()
      const chapter = chaptersRepo.getChapterByNumber(input.seriesSlug, input.chapterNumber)
      if (!chapter) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `No such chapter: ${input.seriesSlug} #${input.chapterNumber}`,
        })
      }
      // Plan 37 K1's order gate: story memory reads the chapters before this one, so a gap would narrate it blind.
      // Only a run that reaches narration is gated; a side story and a later-stage redo are not, and neither is a run
      // from castId or earlier, which stops at the castId review (REVIEW_AFTER) before narration.
      const from = input.fromStage ? STAGE_ORDER.indexOf(input.fromStage) : -1
      const reachesNarration = from === -1 || (from > STAGE_ORDER.indexOf('castId') && from <= STAGE_ORDER.indexOf('narration'))
      if (!input.override && chapter.kind === 'main' && reachesNarration) {
        const gaps = chaptersRepo.unnarratedMainBefore(input.seriesSlug, input.chapterNumber)
        if (gaps.length)
          throw new TRPCError({
            code: 'PRECONDITION_FAILED',
            message: `Chapter ${input.chapterNumber} comes after chapter${gaps.length > 1 ? 's' : ''} ${gaps.join(', ')} with no narration, so its story memory would be missing. Narrate them first, mark them as side stories, or run with override.`,
          })
      }
      const runId = startChapterRun(input.seriesSlug, input.chapterNumber, { fromStage: input.fromStage })
      return { runId }
    }),

  // Runs the chunk stage (YOLO panel detection) for a chapter that already has
  // a raw image. Backgrounded like every other stage — it is minutes of sliding-
  // window inference. Still not part of `STAGE_ORDER`/`run`: a re-chunk deletes
  // every panel, so it is never resumed into automatically.
  runChunk: publicProcedure.input(z.object({ seriesSlug: z.string(), chapterNumber: z.number() })).mutation(({ input }) => {
    requireSignedIn()
    requireModelsReady()
    return { runId: startChunkRun(input.seriesSlug, input.chapterNumber) }
  }),

  // After the chunk canvas saves or adds boxes: frame and detect those panels in the background (startCastIdRefresh).
  refreshCastId: publicProcedure.input(z.object({ chapterId: z.number() })).mutation(({ input }) => {
    const chapter = chaptersRepo.getChapter(input.chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${input.chapterId}` })
    requireSignedIn()
    requireModelsReady()
    return startCastIdRefresh(chapter.seriesSlug, chapter.chapterNumber, chapter.id)
  }),

  /**
   * Clears vision→video outputs, keeps panels/chunk stage. Every clear goes
   * through `deleteAsset()`, and pending jobs are re-queued for every stage so
   * the next `run` resumes from the top instead of thinking those stages are
   * still "done" from before. Refused mid-run: it deletes rows the run is
   * writing.
   */
  reset: publicProcedure
    .input(
      z.object({
        chapterId: z.number(),
        clearSummary: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input: { chapterId, ...options } }) => {
      const chapter = chaptersRepo.getChapter(chapterId)
      if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${chapterId}` })
      if (findActiveRunForChapter(chapter.seriesSlug, chapter.chapterNumber)) {
        throw new TRPCError({ code: 'CONFLICT', message: 'Cancel the running pipeline before resetting this chapter' })
      }
      await clearDownstreamOutputs(chapterId, STAGE_ORDER, options)
    }),

  cancel: publicProcedure.input(z.object({ runId: z.string() })).mutation(({ input }) => ({ cancelled: cancelRun(input.runId) })),

  // In-memory status for a specific run (lost on app restart — for that,
  // use `status` below, which reads the persisted `jobs` log instead).
  runStatus: publicProcedure.input(z.object({ runId: z.string() })).query(({ input }) => {
    const status = getRunStatus(input.runId)
    if (!status) throw new TRPCError({ code: 'NOT_FOUND', message: `Unknown runId: ${input.runId}` })
    return status
  }),

  // Every run currently in flight, across all series. This is what lets a
  // renderer that mounted mid-run (or navigated away and back) recover live
  // progress: the `jobs` table records per-stage status but never the
  // within-stage counter, and the event stream only carries what happens next.
  activeRuns: publicProcedure.query(() => listActiveRuns()),

  // The in-flight run for one chapter, if any — the re-attach lookup for the
  // chapter page. Returns null rather than throwing: "nothing running" is the
  // normal answer here, not an error.
  activeRunForChapter: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number() }))
    .query(({ input }) => findActiveRunForChapter(input.seriesSlug, input.chapterNumber) ?? null),

  // Durable per-stage status for a chapter, derived from the `jobs` table —
  // survives app restarts, unlike `runStatus`.
  status: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number() }))
    .query(({ input }) => getChapterStageStatus(input.seriesSlug, input.chapterNumber)),

  // Every chapter's latest status per stage in one statement: the chapter
  // table's stage strip and the overview's "Needs you" list. A stage with no
  // row is pending, and is simply absent here.
  stagesForSeries: publicProcedure.input(z.string()).query(({ input: seriesSlug }) => {
    const ids = chaptersRepo.listChaptersBySeries(seriesSlug).map((c) => String(c.id))
    const out: Record<number, Partial<Record<ChapterStage, string>>> = {}
    for (const job of jobsRepo.listLatestJobsForEntities('chapter', ids, [...CHAPTER_STAGES])) {
      ;(out[Number(job.entityId)] ??= {})[job.type as ChapterStage] = job.status
    }
    // Optional stages are the exception to "absent = pending": present iff the series has them on
    // (so one that never ran is spelled out as pending, and one switched off is dropped).
    const series = seriesRepo.getSeries(seriesSlug)
    for (const stages of Object.values(out)) {
      for (const stage of CHAPTER_STAGES) {
        if (!OPTIONAL_STAGES.has(stage)) continue
        if (stageEnabled(stage, series)) stages[stage] ??= 'pending'
        else delete stages[stage]
      }
    }
    return out
  }),

  // Streaming subscription. Filters to one
  // run when `runId` is given, otherwise streams every active run's events.
  events: publicProcedure.input(z.object({ runId: z.string().optional() }).optional()).subscription(({ input }) =>
    observable<PipelineEvent>((emit) => {
      return onPipelineEvent((event) => {
        if (!input?.runId || event.runId === input.runId) emit.next(event)
      })
    }),
  ),
})
