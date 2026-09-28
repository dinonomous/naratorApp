import { useCallback, useEffect, useRef, useState } from 'react'
import { THUMBNAIL_STEPS, type ThumbnailEvent, type ThumbnailStep } from '~/features/thumbnail/steps'
import { getTrpc } from '@/lib/trpc'

export type ThumbnailStepStatus = 'pending' | 'running' | 'done' | 'failed'

export interface ThumbnailStepView {
  status: ThumbnailStepStatus
  startedAt?: number
  endedAt?: number
  /** Every line the step reported, oldest first. */
  notes: string[]
  /** The line that sums the step up once it is done. */
  headline?: string
  error?: string
}

export interface ThumbnailRun {
  startedAt: number
  steps: Record<ThumbnailStep, ThumbnailStepView>
  /** Every note in arrival order — the "full log" view. */
  log: { step: ThumbnailStep; text: string }[]
  failed?: string
}

/** Enough to read back a long shortlist; a 200-chapter range is ~50 lines. */
const MAX_LOG = 300

function freshRun(): ThumbnailRun {
  const steps = Object.fromEntries(THUMBNAIL_STEPS.map((s) => [s, { status: 'pending', notes: [] }])) as unknown as Record<
    ThumbnailStep,
    ThumbnailStepView
  >
  return { startedAt: Date.now(), steps, log: [] }
}

function apply(run: ThumbnailRun, e: ThumbnailEvent): ThumbnailRun {
  const prev = run.steps[e.step]
  let next: ThumbnailStepView = prev
  let log = run.log
  switch (e.kind) {
    case 'start':
      // `shortlist` starts once per round: keep what earlier rounds said.
      next = { ...prev, status: 'running', startedAt: prev.startedAt ?? e.at, endedAt: undefined }
      break
    case 'note':
      next = { ...prev, notes: [...prev.notes, e.text], headline: e.headline ? e.text : prev.headline }
      log = [...run.log, { step: e.step, text: e.text }].slice(-MAX_LOG)
      break
    case 'done':
      next = { ...prev, status: 'done', endedAt: e.at }
      break
    case 'failed':
      next = { ...prev, status: 'failed', endedAt: e.at, error: e.text }
      break
  }
  return { ...run, steps: { ...run.steps, [e.step]: next }, log }
}

/**
 * Live progress for thumbnail generates, keyed like the server streams them
 * (steps.ts thumbnailProgressKey), so every range card can run its own.
 *
 * `track` subscribes BEFORE starting the work: the subscription and the
 * mutation share one IPC channel in order, so the first step is never missed.
 * A finished run disappears (its image replaces it); a failed one stays up
 * until the next attempt, so the step that broke is still on screen.
 */
export function useThumbnailProgress() {
  const [runs, setRuns] = useState<Record<string, ThumbnailRun>>({})
  const subs = useRef(new Map<string, { unsubscribe: () => void }>())

  useEffect(() => {
    const open = subs.current
    return () => open.forEach((s) => s.unsubscribe())
  }, [])

  const track = useCallback(async <T,>(key: string, work: () => Promise<T>): Promise<T> => {
    subs.current.get(key)?.unsubscribe()
    setRuns((prev) => ({ ...prev, [key]: freshRun() }))
    subs.current.set(
      key,
      getTrpc().thumbnail.events.subscribe(
        { key },
        { onData: (event) => setRuns((prev) => (prev[key] ? { ...prev, [key]: apply(prev[key], event) } : prev)) },
      ),
    )
    try {
      const out = await work()
      setRuns(({ [key]: _done, ...rest }) => rest)
      return out
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setRuns((prev) => (prev[key] ? { ...prev, [key]: { ...prev[key], failed: message } } : prev))
      throw err
    } finally {
      subs.current.get(key)?.unsubscribe()
      subs.current.delete(key)
    }
  }, [])

  return { run: (key: string): ThumbnailRun | undefined => runs[key], track }
}
