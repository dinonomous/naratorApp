import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getTrpc } from '@/lib/trpc'
import { errorCode, reportError } from '@/lib/report'
import { CHAPTER_STAGES, OPTIONAL_STAGES, STAGE_INFO, type ChapterStage, type Stage } from '@/lib/stages'

export type { ChapterStage, Stage }
export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled'

export interface StageState {
  stage: ChapterStage
  status: StageStatus
  error?: string | null
  current?: number
  total?: number
}

export interface UsePipelineRunOptions {
  onComplete?: () => void
  onStageDone?: (stage: ChapterStage) => void
}

/**
 * Drives one chapter's pipeline run and keeps the UI in sync with it.
 *
 * The run itself lives in the main process and keeps going regardless of what
 * the renderer does — so this hook must treat the backend, never local state,
 * as the source of truth. On every mount it asks whether a run is already in
 * flight for this chapter and re-attaches to it, which is what makes the
 * progress bar survive navigating away mid-run and back.
 */
export function usePipelineRun(seriesSlug: string, chapterNumber: number, options?: UsePipelineRunOptions) {
  const [stages, setStages] = useState<StageState[]>(
    // Optional stages appear only once main says the series has them on (refreshStatus).
    CHAPTER_STAGES.filter((stage) => !OPTIONAL_STAGES.has(stage)).map((stage) => ({ stage, status: 'pending' })),
  )
  const [running, setRunning] = useState(false)
  const [runId, setRunId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const subRef = useRef<{ unsubscribe: () => void } | null>(null)
  // Background castId runs after a box edit (`follow`): they end with their own toast, not "paused for review".
  const boxRunsRef = useRef(new Set<string>())
  // A box edit during a run: main starts a castId run when that one ends, and this page follows it.
  const followNextRef = useRef(false)
  const attachRef = useRef<(id: string) => void>(() => {})

  // Callers pass an object literal, so its identity changes every render.
  // Holding it in a ref keeps `attach` stable — otherwise the mount effect
  // below would tear down and rebuild the subscription on each render.
  const optionsRef = useRef(options)
  optionsRef.current = options

  /**
   * Pulls both halves of the truth and merges them: `pipeline.status` for
   * durable per-stage state (survives restarts) and `activeRunForChapter` for
   * the live within-stage counter (in-memory only, and the piece that used to
   * be unrecoverable after a remount). Returns the live run, if any.
   */
  const refreshStatus = useCallback(async () => {
    try {
      const [status, live] = await Promise.all([
        getTrpc().pipeline.status.query({ seriesSlug, chapterNumber }),
        getTrpc().pipeline.activeRunForChapter.query({ seriesSlug, chapterNumber }),
      ])
      setStages(
        status.map((s) => {
          const base: StageState = {
            stage: s.stage as ChapterStage,
            status: s.status as StageStatus,
            error: s.error,
          }
          // Overlay the counter onto whichever stage the run is actually on.
          if (live && live.lastStage === s.stage) {
            return { ...base, status: 'running', current: live.current, total: live.total }
          }
          return base
        }),
      )
      return live
    } catch (err) {
      // A chapter that does not exist yet on first render is expected; anything else leaves a stale timeline.
      reportError('Could not read the pipeline status', err, { toast: errorCode(err) !== 'NOT_FOUND' })
      return null
    }
  }, [seriesSlug, chapterNumber])

  const stop = useCallback(
    (finalToast?: () => void) => {
      subRef.current?.unsubscribe()
      subRef.current = null
      setRunning(false)
      finalToast?.()
      // never rejects: it reports its own failure. A run already going (the castId run main queued for a box
      // edit made during the last one) is adopted, so its progress shows here too.
      void refreshStatus().then((live) => {
        if (!live) return
        if (followNextRef.current) boxRunsRef.current.add(live.runId)
        followNextRef.current = false
        setRunId(live.runId)
        setRunning(true)
        attachRef.current(live.runId)
      })
    },
    [refreshStatus],
  )

  /** Subscribes to one run's event stream. Safe to call repeatedly. */
  const attach = useCallback(
    (id: string) => {
      subRef.current?.unsubscribe()
      subRef.current = getTrpc().pipeline.events.subscribe(
        { runId: id },
        {
          onData: (event) => {
            if (event.type === 'stage-start' && event.stage) {
              setStages((prev) =>
                prev.map((s) => (s.stage === event.stage ? { ...s, status: 'running', current: 0, total: undefined } : s)),
              )
            } else if (event.type === 'stage-progress' && event.stage) {
              setStages((prev) =>
                prev.map((s) => (s.stage === event.stage ? { ...s, status: 'running', current: event.current, total: event.total } : s)),
              )
            } else if (event.type === 'stage-done' && event.stage) {
              setStages((prev) =>
                prev.map((s) => (s.stage === event.stage ? { ...s, status: 'done', current: undefined, total: undefined } : s)),
              )
              optionsRef.current?.onStageDone?.(event.stage)
            } else if (event.type === 'stage-failed' && event.stage) {
              const errMsg = event.error || event.message || `Stage ${event.stage} failed`
              setError(errMsg)
              setStages((prev) => prev.map((s) => (s.stage === event.stage ? { ...s, status: 'failed', error: errMsg } : s)))
              toast.error(`Stage ${event.stage} failed`, { description: errMsg })
            } else if (event.type === 'run-complete') {
              // A stage on run-complete means the run stopped at a review checkpoint.
              const paused = event.stage
              const boxRun = boxRunsRef.current.delete(event.runId)
              stop(() => {
                if (boxRun) {
                  toast.success(`Chapter ${chapterNumber}: changed panels framed and checked for faces`)
                } else if (paused) {
                  toast.info(`Chapter ${chapterNumber}: ${STAGE_INFO[paused].label} done — paused for review`, {
                    description: 'Check the result, then press Continue.',
                  })
                } else {
                  toast.success(`Chapter ${chapterNumber}: pipeline complete`)
                }
                optionsRef.current?.onComplete?.()
              })
            } else if (event.type === 'run-cancelled') {
              stop(() => toast.info(`Chapter ${chapterNumber}: pipeline cancelled`))
            } else if (event.type === 'run-failed') {
              const errMsg = event.error ?? event.message
              setError(errMsg)
              stop(() => toast.error(`Chapter ${chapterNumber}: pipeline failed`, { id: `run-failed:${event.runId}`, description: errMsg }))
            }
          },
          onError: (err) => {
            const errMsg = String(err)
            setError(errMsg)
            stop(() => toast.error('Lost connection to the pipeline event stream', { description: errMsg }))
          },
        },
      )
    },
    [stop, chapterNumber],
  )

  attachRef.current = attach

  /**
   * Follows the background castId run a chunk-canvas save started (main's pipeline.refreshCastId): the Cast ID
   * tile shows its progress like any run. Only that tile moves; the later stages keep their state.
   */
  const follow = useCallback(
    ({ runId: id, queued }: { runId: string; queued: boolean }) => {
      if (queued) {
        followNextRef.current = true
        return
      }
      boxRunsRef.current.add(id)
      setError(null)
      setRunId(id)
      setRunning(true)
      setStages((prev) => prev.map((s) => (s.stage === 'castId' ? { ...s, status: 'running', current: 0, total: undefined } : s)))
      attach(id)
    },
    [attach],
  )

  // Re-attach on mount: if this chapter is already running (started here before
  // navigating away, or from another page entirely), adopt it rather than
  // showing a dead timeline next to a run that is very much alive.
  useEffect(() => {
    let cancelled = false
    refreshStatus()
      .then((live) => {
        if (cancelled || !live) return
        setRunId(live.runId)
        setRunning(true)
        attach(live.runId)
      })
      .catch((err) => reportError('Could not re-attach to the running pipeline', err))

    return () => {
      cancelled = true
      subRef.current?.unsubscribe()
      subRef.current = null
    }
  }, [seriesSlug, chapterNumber, refreshStatus, attach])

  /**
   * A refused start usually means main already has a run for this chapter (it
   * allows one at a time). Re-sync the timeline and adopt that run, the same
   * way mounting mid-run does, instead of leaving the UI idle beside it.
   */
  const startFailed = useCallback(
    async (err: unknown, title: string) => {
      const message = err instanceof Error ? err.message : String(err)
      toast.error(title, { description: message })
      const live = await refreshStatus()
      if (live) {
        setRunId(live.runId)
        attach(live.runId)
        return
      }
      setRunning(false)
      setError(message)
    },
    [refreshStatus, attach],
  )

  const start = useCallback(
    async (fromStage?: Stage) => {
      setError(null)
      setRunning(true)

      try {
        const { runId: newRunId } = await getTrpc().pipeline.run.mutate({
          seriesSlug,
          chapterNumber,
          fromStage,
        })
        // Only now that main accepted the run: resetting first would blank the
        // timeline of a run main refused because another is already going.
        setStages((prev) => {
          const targetStage = fromStage || prev.find((s) => s.status !== 'done' && s.stage !== 'chunk')?.stage || 'vision'
          // Looked up in the list itself: it is shorter than CHAPTER_STAGES when an optional stage is off.
          const targetIdx = prev.findIndex((s) => s.stage === targetStage)
          return prev.map((s, i) => {
            if (i === targetIdx) return { ...s, status: 'running', current: 0 }
            if (i > targetIdx) return { ...s, status: 'pending', current: undefined }
            return s
          })
        })
        setRunId(newRunId)
        attach(newRunId)
      } catch (err) {
        await startFailed(err, 'Failed to start pipeline run')
      }
    },
    [seriesSlug, chapterNumber, attach, startFailed],
  )

  /**
   * Chunking is a background run like any other now, so it goes through the
   * same attach/event path — it just isn't part of `pipeline.run`, because a
   * re-chunk deletes every panel (see main's CHAPTER_STAGES).
   */
  const startChunk = useCallback(async () => {
    setError(null)
    setRunning(true)
    try {
      const { runId: newRunId } = await getTrpc().pipeline.runChunk.mutate({ seriesSlug, chapterNumber })
      setStages((prev) => prev.map((s) => (s.stage === 'chunk' ? { ...s, status: 'running', current: 0 } : s)))
      setRunId(newRunId)
      attach(newRunId)
    } catch (err) {
      await startFailed(err, 'Failed to start the chunk stage')
    }
  }, [seriesSlug, chapterNumber, attach, startFailed])

  const cancel = useCallback(async () => {
    if (!runId) return
    try {
      await getTrpc().pipeline.cancel.mutate({ runId })
    } catch (err) {
      reportError('Failed to cancel the pipeline run', err)
    }
  }, [runId])

  return {
    stages,
    running,
    error,
    runId,
    start,
    startChunk,
    follow,
    cancel,
    refreshStatus,
  }
}
