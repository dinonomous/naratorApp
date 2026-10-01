import { useCallback, useEffect, useRef, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import type { Stage } from './usePipelineRun'

export interface ActiveRun {
  runId: string
  seriesSlug: string
  chapterNumber: number
  stage?: Stage
  current?: number
  total?: number
  message?: string
}

/**
 * Every pipeline run currently in flight, app-wide, kept live.
 *
 * Runs live in the main process and outlive whatever page started them, so
 * this deliberately has no "start" of its own — it only observes. Two sources
 * feed it: one snapshot on mount (so a page opened mid-run isn't blank until
 * the next tick) and then the unfiltered event stream for updates.
 */
export function useActiveRuns() {
  const [runs, setRuns] = useState<ActiveRun[]>([])
  const [loaded, setLoaded] = useState(false)
  const subRef = useRef<{ unsubscribe: () => void } | null>(null)

  const refresh = useCallback(async () => {
    try {
      const snapshot = await getTrpc().pipeline.activeRuns.query()
      setRuns(
        snapshot.map((run) => ({
          runId: run.runId,
          seriesSlug: run.seriesSlug,
          chapterNumber: run.chapterNumber,
          stage: run.lastStage as Stage | undefined,
          current: run.current,
          total: run.total,
          message: run.message,
        })),
      )
    } catch (err) {
      // The panel would otherwise sit empty beside runs that are very much alive.
      reportError('Could not read the running jobs', err)
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void refresh() // never rejects: it reports its own failure

    subRef.current = getTrpc().pipeline.events.subscribe(undefined, {
      onData: (event) => {
        if (cancelled) return

        // News from a stage (castResolve naming faces): a toast, not run state.
        // Keyed by run + index, because this hook is mounted more than once and
        // sonner drops a second toast with the same id.
        if (event.type === 'notice') {
          event.notices?.forEach((n, i) =>
            toast.success(n.title, { id: `notice:${event.runId}:${event.message}:${i}`, description: n.description, duration: 8000 }),
          )
          return
        }

        // A run ending changes membership, not just a field — re-read the
        // snapshot so finished runs drop out and nothing lingers at 100%.
        if (
          event.type === 'run-complete' ||
          event.type === 'run-failed' ||
          event.type === 'run-cancelled'
        ) {
          // The chapter page toasts this too, but only while it is open; same id, so never twice.
          if (event.type === 'run-failed') {
            toast.error(`${event.seriesSlug} #${event.chapterNumber}: pipeline failed`, {
              id: `run-failed:${event.runId}`,
              description: event.error ?? event.message,
            })
          }
          void refresh()
          return
        }

        setRuns((prev) => {
          const idx = prev.findIndex((r) => r.runId === event.runId)
          const next: ActiveRun = {
            runId: event.runId,
            seriesSlug: event.seriesSlug,
            chapterNumber: event.chapterNumber,
            stage: (event.stage as Stage | undefined) ?? prev[idx]?.stage,
            current: event.type === 'stage-progress' ? event.current : undefined,
            total: event.type === 'stage-progress' ? event.total : undefined,
            message: event.message,
          }
          // A run we've never seen (started from another window/page) simply
          // appends — that's the case the snapshot alone would have missed.
          if (idx === -1) return [...prev, next]
          const copy = [...prev]
          copy[idx] = next
          return copy
        })
      },
      onError: (err) => reportError('Lost live job updates (the jobs themselves are unaffected)', err),
    })

    return () => {
      cancelled = true
      subRef.current?.unsubscribe()
      subRef.current = null
    }
  }, [refresh])

  return { runs, loaded, refresh }
}
