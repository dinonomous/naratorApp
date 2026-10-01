import { useState } from 'react'
import { Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { ChapterRangesSection } from '@/components/series/ChapterRangesSection'
import { useChapters } from '@/hooks/useChapters'
import { useChapterRanges } from '@/hooks/useChapterRanges'
import { useRunRefresh } from '@/hooks/useRunRefresh'

/**
 * What gets uploaded: chapter videos joined into upload-length videos, and the
 * full recap. (The cover and end-credits loop they use live in Settings.)
 */
export default function SeriesVideosPage() {
  return <SeriesLayout>{(ctx) => <Videos {...ctx} />}</SeriesLayout>
}

function Videos({ slug, series }: SeriesContext) {
  const { chapters, refetch: refetchChapters } = useChapters(slug)
  const { ranges, loading, refetch } = useChapterRanges(slug)
  // The video stage is what makes a chapter eligible for a range.
  useRunRefresh(slug, refetch, refetchChapters)
  const [recapOpen, setRecapOpen] = useState(false)
  const rendered = chapters.filter((c) => c.videoUrl).length

  return (
    <PageBody width="wide">
      <div className="space-y-4">
        {series.fullRecapUrl && (
          <div className="overflow-hidden rounded-xl border bg-card">
            <div className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-primary">Full recap</p>
                <p className="text-[12px] text-muted-foreground">
                  All {rendered} rendered chapters in one video. Rebuilt whenever a chapter video changes.
                </p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => setRecapOpen((v) => !v)}>
                <Play className="fill-current" />
                {recapOpen ? 'Hide' : 'Play'}
              </Button>
            </div>
            {recapOpen && <video src={series.fullRecapUrl} controls autoPlay className="aspect-video w-full bg-black" />}
          </div>
        )}

        <Section title={`Videos · ${ranges.length}`}>
          <ChapterRangesSection
            ranges={ranges}
            chapters={chapters}
            loading={loading}
            seriesSlug={slug}
            hasEndCredits={Boolean(series.endCreditsUrl)}
            onChanged={refetch}
          />
        </Section>
      </div>
    </PageBody>
  )
}
