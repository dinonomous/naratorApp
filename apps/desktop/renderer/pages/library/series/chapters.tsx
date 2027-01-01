import { useState } from 'react'
import { ChevronDown, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { ChaptersSection } from '@/components/series/chapters/ChaptersSection'
import { AddChapterCard } from '@/components/series/chapters/AddChapterCard'
import { useChapters } from '@/hooks/useChapters'
import { useSeriesStages } from '@/hooks/useSeriesStages'
import { useRunRefresh } from '@/hooks/useRunRefresh'
import { useSeriesSyncRefresh } from '@/hooks/useSeriesSyncRefresh'
import { getTrpc } from '@/lib/trpc'

function checkedAgo(atMs: number): string {
  const minutes = Math.round((Date.now() - atMs) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.round(hours / 24)} d ago`
}

export default function SeriesChaptersPage() {
  return <SeriesLayout>{(ctx) => <Chapters {...ctx} />}</SeriesLayout>
}

function Chapters({ slug, series, refetchSeries }: SeriesContext) {
  const { chapters, loading, refetch } = useChapters(slug)
  const { stages, refetch: refetchStages } = useSeriesStages(slug, chapters)
  const [syncing, setSyncing] = useState(false)
  const [togglingWatch, setTogglingWatch] = useState(false)
  // A run started from a chapter workspace writes panels, videos and statuses
  // here; without this the list keeps the counts it had when the tab opened.
  useRunRefresh(slug, refetch)
  // A background check (or the tray's Check now) can add chapters while this page is open.
  useSeriesSyncRefresh(slug, refetch, refetchStages, refetchSeries)

  const canSync = Boolean(series.sourceId && series.sourceExternalId)
  const pulled = chapters.filter((c) => c.hasRawImage).length
  const syncInfo = series.sync
  const syncNote = !syncInfo.autoCheck
    ? 'Auto-check is off in Settings → Library updates.'
    : syncInfo.lastError
      ? `Last check failed: ${syncInfo.lastError}`
      : syncInfo.lastCheckedAtMs
        ? `Auto-checked ${checkedAgo(syncInfo.lastCheckedAtMs)}.`
        : 'Not auto-checked yet.'

  const refreshAll = async () => {
    await Promise.all([refetch(), refetchStages(), refetchSeries()])
  }

  const sync = async () => {
    setSyncing(true)
    try {
      const result = await getTrpc().series.syncChapters.mutate(slug)
      await refreshAll()
      toast.success(result.registered.length === 0 ? 'Already up to date' : `${result.registered.length} new chapter(s) registered`)
    } catch (err) {
      reportError('Failed to sync chapters', err)
    } finally {
      setSyncing(false)
    }
  }

  const toggleWatch = async (watched: boolean) => {
    setTogglingWatch(true)
    try {
      await getTrpc().series.setSeriesWatched.mutate({ slug, watched })
      await refetchSeries()
    } catch (err) {
      reportError('Could not change auto-check', err)
    } finally {
      setTogglingWatch(false)
    }
  }

  return (
    <PageBody width="wide">
      <div className="space-y-4">
        <Section
          title={`Chapters · ${chapters.length}`}
          description={
            canSync
              ? `${pulled} pulled. Sync registers chapters the source has added since; each still needs its image pulled. ${syncNote}`
              : 'This series has no linked source, so chapters are added by URL or from image files below.'
          }
          actions={
            canSync && (
              <>
                <label
                  className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"
                  title="Check this series from the background poller (Settings → Library updates)"
                >
                  <Checkbox
                    checked={series.sync.watched}
                    onCheckedChange={(v) => void toggleWatch(v === true)}
                    disabled={togglingWatch || !series.sync.autoCheck}
                  />
                  Auto-check
                </label>
                <Button variant="secondary" size="sm" onClick={sync} disabled={syncing}>
                  {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                  Sync chapters
                </Button>
              </>
            )
          }
        >
          <ChaptersSection chapters={chapters} stages={stages} loading={loading} seriesSlug={slug} onChanged={refreshAll} />
        </Section>

        <details className="group rounded-xl border" open={!canSync || undefined}>
          <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-4 py-2.5 text-[13px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
            Add a chapter
            <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-t p-4">
            <AddChapterCard seriesSlug={slug} onAdded={refreshAll} />
          </div>
        </details>
      </div>
    </PageBody>
  )
}
