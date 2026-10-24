import Link from 'next/link'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { StageTile } from '@/components/StageTile'
import { getTrpc } from '@/lib/trpc'
import { STAGE_INFO } from '@/lib/stages'
import type { ActiveRun } from '@/hooks/useActiveRuns'

async function cancelRun(runId: string, label: string) {
  try {
    await getTrpc().pipeline.cancel.mutate({ runId })
    toast.info(`Cancelling ${label}…`)
  } catch (err) {
    reportError('Failed to cancel the run', err)
  }
}

/**
 * Live view of what the app is doing right now. The Activity table below it
 * reads the durable `jobs` log, which only gains a row once a stage finishes —
 * so mid-run there is nothing there to see. This fills exactly that gap.
 */
export function ActiveRunsPanel({ runs, titles }: { runs: ActiveRun[]; titles: Map<string, string> }) {
  if (runs.length === 0) return null

  return (
    <div className="grid gap-2 lg:grid-cols-2">
      {runs.map((run) => {
        const series = titles.get(run.seriesSlug) || run.seriesSlug
        const label = `${series} · Chapter ${run.chapterNumber}`
        const hasCount = run.total !== undefined && run.total > 0
        const percent = hasCount ? Math.min(100, Math.round(((run.current ?? 0) / run.total!) * 100)) : 0

        return (
          <div key={run.runId} className="rounded-xl border bg-card px-3.5 py-3">
            <div className="flex items-center gap-2.5">
              {run.stage && <StageTile stage={run.stage} />}
              <div className="min-w-0 flex-1">
                <Link
                  href={`/library/chapter?slug=${encodeURIComponent(run.seriesSlug)}&chapter=${run.chapterNumber}`}
                  className="block truncate font-medium text-primary hover:underline"
                >
                  {label}
                </Link>
                <p className="truncate text-[12px] text-muted-foreground">
                  {run.stage ? STAGE_INFO[run.stage].label : 'Starting'}
                  {hasCount && ` · ${run.current ?? 0} of ${run.total}`}
                  {run.message && !hasCount && ` · ${run.message}`}
                </p>
              </div>
              <Button
                size="icon"
                variant="ghost"
                className="size-7 text-muted-foreground"
                title="Cancel this run"
                aria-label={`Cancel ${label}`}
                onClick={() => cancelRun(run.runId, label)}
              >
                <X className="size-3.5" />
              </Button>
            </div>

            {/* Indeterminate until the stage reports a total — a 0% bar next to
                a stage that is genuinely working reads as "stuck". */}
            <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-fill">
              {hasCount ? (
                <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${percent}%` }} />
              ) : (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-brand/50" />
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
