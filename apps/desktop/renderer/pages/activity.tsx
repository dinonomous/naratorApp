import { useCallback, useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { Activity as ActivityIcon, Loader2, RefreshCw } from 'lucide-react'
import { StageTile } from '@/components/StageTile'
import { useSeriesList } from '@/hooks/useSeries'
import { isChapterStage, stageLabel } from '@/lib/stages'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { PageBody, PageHeader, Section } from '@/components/layout/Page'
import { Pager } from '@/components/ui/pager'
import { ActiveRunsPanel } from '@/components/ActiveRunsPanel'
import { useActiveRuns } from '@/hooks/useActiveRuns'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type JobRow = RouterOutputs['jobs']['listRecent'][number]

function statusVariant(status: string): 'success' | 'brand' | 'destructive' | 'secondary' {
  if (status === 'done') return 'success'
  if (status === 'running') return 'brand'
  if (status === 'failed') return 'destructive'
  return 'secondary'
}

/** `startedAt`/`finishedAt` are SQLite `current_timestamp` strings (UTC, no zone marker). */
function parseTs(value: string | null): number | null {
  if (!value) return null
  const ms = Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`)
  return Number.isFinite(ms) ? ms : null
}

function formatDuration(job: JobRow): string {
  const started = parseTs(job.startedAt)
  const finished = parseTs(job.finishedAt)
  if (started === null || finished === null) return '—'
  const seconds = Math.max(0, Math.round((finished - started) / 1000))
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function formatWhen(job: JobRow): string {
  const ms = parseTs(job.startedAt ?? job.createdAt)
  if (ms === null) return '—'
  return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function entityLabel(job: JobRow, titles: Map<string, string>): React.ReactNode {
  if (!job.seriesSlug) return <span className="text-muted-foreground">deleted</span>

  const series = titles.get(job.seriesSlug) || job.seriesSlug
  const label =
    job.chapterNumber !== null
      ? `${series} · Chapter ${job.chapterNumber}${job.panelIndex !== null ? ` · panel ${job.panelIndex}` : ''}`
      : series

  const href =
    job.chapterNumber !== null
      ? `/library/chapter?slug=${encodeURIComponent(job.seriesSlug)}&chapter=${job.chapterNumber}`
      : `/library/series?slug=${encodeURIComponent(job.seriesSlug)}`

  return (
    <Link href={href} className="hover:text-foreground hover:underline">
      {label}
    </Link>
  )
}

/**
 * Cross-series view of the `jobs` log. `pipeline.status` already answers
 * "where is this chapter"; this answers "what has run lately, and what
 * failed" — the question you have after leaving a long run unattended.
 */
const PAGE_SIZE = 25

export default function ActivityPage() {
  const [jobs, setJobs] = useState<JobRow[]>([])
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(0)
  const { runs } = useActiveRuns()
  const { series } = useSeriesList()
  const titles = new Map(series.map((s) => [s.slug, s.title]))

  const load = useCallback(async () => {
    setLoading(true)
    try {
      // The whole window comes back in one query (a few hundred small rows) and
      // is paged here — the feed is read newest-first and rarely walked far.
      setJobs(await getTrpc().jobs.listRecent.query({ limit: 500 }))
    } catch (err) {
      toast.error('Failed to load activity', { description: String(err) })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // A stage only lands in the `jobs` log once it finishes, so the table below
  // is stale the moment anything is running. Re-read it whenever the set of
  // in-flight runs changes — that's precisely when a new row appeared.
  const activeCount = runs.length
  useEffect(() => {
    load()
  }, [activeCount, load])

  const failed = jobs.filter((j) => j.status === 'failed').length
  const running = jobs.filter((j) => j.status === 'running').length

  return (
    <>
      <Head>
        <title>Activity — Narator</title>
      </Head>

      <PageHeader
        title="Activity"
        description="Every pipeline stage this app has run, newest first."
        actions={
          <Button variant="secondary" size="sm" onClick={load} disabled={loading}>
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            Refresh
          </Button>
        }
      />

      <PageBody width="wide">
        <div className="space-y-6">
          {runs.length > 0 && (
            <Section
              title="Running now"
              description="Live progress from the main process. These keep going while you work elsewhere in the app."
            >
              <ActiveRunsPanel runs={runs} titles={titles} />
            </Section>
          )}

          <div className="space-y-4">
            {(failed > 0 || running > 0) && (
              <div className="flex gap-2">
                {running > 0 && <Badge variant="brand">{running} running</Badge>}
                {failed > 0 && <Badge variant="destructive">{failed} failed</Badge>}
              </div>
            )}

          {loading && jobs.length === 0 ? (
            <LoadingState />
          ) : jobs.length === 0 ? (
            <EmptyState
              icon={ActivityIcon}
              title="Nothing has run yet"
              description="Stage runs appear here as soon as you start a pipeline on a chapter."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="w-36">When</TableHead>
                    <TableHead className="w-40">Stage</TableHead>
                    <TableHead>Target</TableHead>
                    <TableHead className="w-28">Status</TableHead>
                    <TableHead className="w-24 text-right">Duration</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {jobs.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((job) => (
                    <TableRow key={job.id}>
                      <TableCell className="text-[12px] text-muted-foreground">{formatWhen(job)}</TableCell>
                      <TableCell>
                        <span className="flex items-center gap-2 font-medium text-primary">
                          {isChapterStage(job.type) && <StageTile stage={job.type} size="sm" />}
                          {stageLabel(job.type)}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-0">
                        <div className="truncate text-muted-foreground">{entityLabel(job, titles)}</div>
                        {job.error && (
                          <p
                            className="mt-0.5 truncate text-[12px] text-destructive"
                            title={job.error}
                            data-selectable
                          >
                            {job.error}
                          </p>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(job.status)}>{job.status}</Badge>
                      </TableCell>
                      <TableCell className="text-right text-muted-foreground">
                        {formatDuration(job)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <Pager page={page} pageSize={PAGE_SIZE} total={jobs.length} onPageChange={setPage} />
          </div>
        </div>
      </PageBody>
    </>
  )
}
