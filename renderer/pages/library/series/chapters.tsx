import { useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { ChaptersSection } from '@/components/series/ChaptersSection'
import { AddChapterCard } from '@/components/series/AddChapterCard'
import { useChapters } from '@/hooks/useChapters'
import { getTrpc } from '@/lib/trpc'

export default function SeriesChaptersPage() {
  return <SeriesLayout>{(ctx) => <Chapters {...ctx} />}</SeriesLayout>
}

function Chapters({ slug, series }: SeriesContext) {
  const { chapters, loading, refetch } = useChapters(slug)
  const [syncing, setSyncing] = useState(false)

  const canSync = Boolean(series.sourceId && series.sourceExternalId)

  const sync = async () => {
    setSyncing(true)
    try {
      const result = await getTrpc().series.syncChapters.mutate(slug)
      await refetch()
      toast.success(
        result.registered.length === 0
          ? 'Already up to date'
          : `${result.registered.length} new chapter(s) registered`,
      )
    } catch (err) {
      toast.error('Failed to sync chapters', { description: String(err) })
    } finally {
      setSyncing(false)
    }
  }

  return (
    <PageBody width="wide">
      <div className="space-y-8">
        <Section
          title={`Chapters (${chapters.length})`}
          description={
            canSync
              ? 'Syncing registers any chapter the source has added since the last check. Registered chapters still need their image pulled.'
              : 'This series has no linked source, so chapters are added by URL below.'
          }
          actions={
            canSync && (
              <Button variant="outline" size="sm" onClick={sync} disabled={syncing}>
                {syncing ? (
                  <Loader2 className="mr-2 size-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-2 size-4" />
                )}
                Sync chapters
              </Button>
            )
          }
        >
          <ChaptersSection
            chapters={chapters}
            loading={loading}
            seriesSlug={slug}
            onChanged={refetch}
          />
        </Section>

        <AddChapterCard seriesSlug={slug} onAdded={refetch} />
      </div>
    </PageBody>
  )
}
