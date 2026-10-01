import { useState } from 'react'
import { ChevronDown, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { ChaptersSection } from '@/components/series/ChaptersSection'
import { AddChapterCard } from '@/components/series/AddChapterCard'
import { useChapters } from '@/hooks/useChapters'
import { useSeriesStages } from '@/hooks/useSeriesStages'
import { useRunRefresh } from '@/hooks/useRunRefresh'
import { getTrpc } from '@/lib/trpc'

export default function SeriesChaptersPage() {
  return <SeriesLayout>{(ctx) => <Chapters {...ctx} />}</SeriesLayout>
}

function Chapters({ slug, series }: SeriesContext) {
  const { chapters, loading, refetch } = useChapters(slug)
  const { stages, refetch: refetchStages } = useSeriesStages(slug, chapters)
  const [syncing, setSyncing] = useState(false)
  // A run started from a chapter workspace writes panels, videos and statuses
  // here; without this the list keeps the counts it had when the tab opened.
  useRunRefresh(slug, refetch)

  const canSync = Boolean(series.sourceId && series.sourceExternalId)
  const pulled = chapters.filter((c) => c.rawImageUrl).length

  const refreshAll = async () => {
    await Promise.all([refetch(), refetchStages()])
  }

  const sync = async () => {
    setSyncing(true)
    try {
      const result = await getTrpc().series.syncChapters.mutate(slug)
      await refreshAll()
      toast.success(
        result.registered.length === 0 ? 'Already up to date' : `${result.registered.length} new chapter(s) registered`,
      )
    } catch (err) {
      toast.error('Failed to sync chapters', { description: String(err) })
    } finally {
      setSyncing(false)
    }
  }

  return (
    <PageBody width="wide">
      <div className="space-y-4">
        <Section
          title={`Chapters · ${chapters.length}`}
          description={
            canSync
              ? `${pulled} pulled. Sync registers chapters the source has added since; each still needs its image pulled.`
              : 'This series has no linked source, so chapters are added by URL below.'
          }
          actions={
            canSync && (
              <Button variant="secondary" size="sm" onClick={sync} disabled={syncing}>
                {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                Sync chapters
              </Button>
            )
          }
        >
          <ChaptersSection
            chapters={chapters}
            stages={stages}
            loading={loading}
            seriesSlug={slug}
            onChanged={refreshAll}
          />
        </Section>

        <details className="group rounded-xl border" open={!canSync || undefined}>
          <summary className="flex cursor-pointer list-none items-center justify-between rounded-xl px-4 py-2.5 text-[13px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
            Add a chapter by URL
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
