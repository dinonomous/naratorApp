import Link from 'next/link'
import { Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { getTrpc } from '@/lib/trpc'
import type { ActiveRun } from '@/hooks/useActiveRuns'

const STAGE_LABELS: Record<string, string> = {
  castId: 'Cast ID',
  vision: 'Vision',
  narration: 'Narration',
  tts: 'TTS',
  video: 'Video',
  castResolve: 'Cast names',
}

async function cancelRun(runId: string, label: string) {
  try {
    await getTrpc().pipeline.cancel.mutate({ runId })
    toast.info(`Cancelling ${label}…`)
  } catch (err) {
    toast.error('Failed to cancel the run', { description: String(err) })
  }
}

/**
 * Live view of what the app is doing right now. The Activity table below it
 * reads the durable `jobs` log, which only gains a row once a stage finishes —
 * so mid-run there is nothing there to see. This fills exactly that gap.
 */
export function ActiveRunsPanel({ runs }: { runs: ActiveRun[] }) {
  if (runs.length === 0) return null

  return (
    <div className="space-y-2">
      {runs.map((run) => {
        const label = `${run.seriesSlug} #${run.chapterNumber}`
        const hasCount = run.total !== undefined && run.total > 0
        const percent = hasCount
          ? Math.min(100, Math.round(((run.current ?? 0) / run.total!) * 100))
          : 0

        return (
          <div
            key={run.runId}
            className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2.5"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <Loader2 className="size-3.5 shrink-0 animate-spin text-amber-500" />
                <Link
                  href={`/library/chapter?slug=${encodeURIComponent(run.seriesSlug)}&chapter=${run.chapterNumber}`}
                  className="truncate text-sm font-medium hover:underline"
                >
                  {label}
                </Link>
                {run.stage && (
                  <Badge variant="warning" className="shrink-0">
                    {STAGE_LABELS[run.stage] ?? run.stage}
                  </Badge>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {hasCount && (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {run.current ?? 0} / {run.total} ({percent}%)
                  </span>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="size-7 p-0"
                  title="Cancel this run"
                  aria-label={`Cancel ${label}`}
                  onClick={() => cancelRun(run.runId, label)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            </div>

            {/* Indeterminate until the stage reports a total — a 0% bar next to
                a stage that is genuinely working reads as "stuck". */}
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
              {hasCount ? (
                <div
                  className="h-full bg-amber-500 transition-all duration-300"
                  style={{ width: `${percent}%` }}
                />
              ) : (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-amber-500/60" />
              )}
            </div>

            {run.message && (
              <p className="mt-1.5 truncate text-xs text-muted-foreground" title={run.message}>
                {run.message}
              </p>
            )}
          </div>
        )
      })}
    </div>
  )
}
