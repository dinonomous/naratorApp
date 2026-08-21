import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { getTrpc } from '@/lib/trpc'

export type Stage = 'vision' | 'narration' | 'tts' | 'video'
export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled'

export interface StageState {
  stage: Stage
  status: StageStatus
  error?: string | null
  current?: number
  total?: number
}

const STAGE_ORDER: Stage[] = ['vision', 'narration', 'tts', 'video']

export interface UsePipelineRunOptions {
  onComplete?: () => void
  onStageDone?: (stage: Stage) => void
}

export function usePipelineRun(
  seriesSlug: string,
  chapterNumber: number,
  options?: UsePipelineRunOptions,
) {
  const [stages, setStages] = useState<StageState[]>(
    STAGE_ORDER.map((stage) => ({ stage, status: 'pending' })),
  )
  const [running, setRunning] = useState(false)
  const [runId, setRunId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const subRef = useRef<{ unsubscribe: () => void } | null>(null)

  const refreshStatus = useCallback(async () => {
    try {
      const status = await getTrpc().pipeline.status.query({ seriesSlug, chapterNumber })
      setStages(
        status.map((s) => ({
          stage: s.stage as Stage,
          status: s.status as StageStatus,
          error: s.error,
        })),
      )
    } catch {
      /* chapter may not exist yet on first render */
    }
  }, [seriesSlug, chapterNumber])

  useEffect(() => {
    refreshStatus().catch(() => {})
    return () => {
      subRef.current?.unsubscribe()
      subRef.current = null
    }
  }, [seriesSlug, chapterNumber, refreshStatus])

  const stop = useCallback(
    (finalToast?: () => void) => {
      subRef.current?.unsubscribe()
      subRef.current = null
      setRunning(false)
      finalToast?.()
      refreshStatus().catch(() => {})
    },
    [refreshStatus],
  )

  const start = useCallback(
    async (fromStage?: Stage) => {
      setError(null)
      setRunning(true)

      setStages((prev) => {
        const targetStage = fromStage || prev.find((s) => s.status !== 'done')?.stage || 'vision'
        const targetIdx = STAGE_ORDER.indexOf(targetStage)
        return prev.map((s, i) => {
          if (i === targetIdx) return { ...s, status: 'running', current: 0 }
          if (i > targetIdx) return { ...s, status: 'pending', current: undefined }
          return s
        })
      })

      try {
        const { runId: newRunId } = await getTrpc().pipeline.run.mutate({
          seriesSlug,
          chapterNumber,
          fromStage,
        })
        setRunId(newRunId)

        subRef.current?.unsubscribe()
        subRef.current = getTrpc().pipeline.events.subscribe(
          { runId: newRunId },
          {
            onData: (event) => {
              if (event.type === 'stage-start' && event.stage) {
                setStages((prev) =>
                  prev.map((s) =>
                    s.stage === event.stage ? { ...s, status: 'running', current: 0 } : s,
                  ),
                )
              } else if (event.type === 'stage-progress' && event.stage) {
                setStages((prev) =>
                  prev.map((s) =>
                    s.stage === event.stage
                      ? { ...s, status: 'running', current: event.current, total: event.total }
                      : s,
                  ),
                )
              } else if (event.type === 'stage-done' && event.stage) {
                setStages((prev) =>
                  prev.map((s) =>
                    s.stage === event.stage ? { ...s, status: 'done', current: undefined } : s,
                  ),
                )
                options?.onStageDone?.(event.stage)
              } else if (event.type === 'stage-failed' && event.stage) {
                const errMsg = event.error || event.message || `Stage ${event.stage} failed`
                setError(errMsg)
                setStages((prev) =>
                  prev.map((s) =>
                    s.stage === event.stage ? { ...s, status: 'failed', error: errMsg } : s,
                  ),
                )
                toast.error(`Stage ${event.stage} failed`, { description: errMsg })
              } else if (event.type === 'run-complete') {
                stop(() => {
                  toast.success(`Chapter ${chapterNumber}: pipeline complete`)
                  options?.onComplete?.()
                })
              } else if (event.type === 'run-cancelled') {
                stop(() => toast.info(`Chapter ${chapterNumber}: pipeline cancelled`))
              } else if (event.type === 'run-failed') {
                const errMsg = event.error ?? event.message
                setError(errMsg)
                stop(() => toast.error(`Chapter ${chapterNumber}: pipeline failed`, { description: errMsg }))
              }
            },
            onError: (err) => {
              const errMsg = String(err)
              setError(errMsg)
              stop(() => toast.error('Lost connection to the pipeline event stream', { description: errMsg }))
            },
          },
        )
      } catch (err) {
        setRunning(false)
        const message = err instanceof Error ? err.message : String(err)
        setError(message)
        toast.error('Failed to start pipeline run', { description: message })
      }
    },
    [seriesSlug, chapterNumber, stop, options],
  )

  const cancel = useCallback(async () => {
    if (!runId) return
    try {
      await getTrpc().pipeline.cancel.mutate({ runId })
    } catch (err) {
      toast.error('Failed to cancel the pipeline run', { description: String(err) })
    }
  }, [runId])

  return {
    stages,
    running,
    error,
    runId,
    start,
    cancel,
    refreshStatus,
  }
}
