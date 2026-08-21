import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { ChapterRangesSection } from '@/components/series/ChapterRangesSection'
import { ThumbnailCard, EndCreditsCard } from '@/components/series/SeriesMedia'
import { useChapters } from '@/hooks/useChapters'
import { useChapterRanges } from '@/hooks/useChapterRanges'

/**
 * Output-side of the series: the upload artefacts. Chapter ranges group
 * already-rendered chapter videos into upload-length parts, and the two media
 * cards own the assets those parts are built from.
 */
export default function SeriesRendersPage() {
  return (
    <SeriesLayout description="Upload artefacts — parts, thumbnails, and the end-credits loop.">
      {(ctx) => <Renders {...ctx} />}
    </SeriesLayout>
  )
}

function Renders({ slug, series, refetchSeries }: SeriesContext) {
  const { chapters } = useChapters(slug)
  const { ranges, loading, refetch } = useChapterRanges(slug)

  return (
    <PageBody width="wide">
      <div className="space-y-8">
        <Section
          title="Chapter ranges"
          description="Group rendered chapters into one video — “Chapters 7–12” as a single upload."
        >
          <ChapterRangesSection
            ranges={ranges}
            chapters={chapters}
            loading={loading}
            seriesSlug={slug}
            hasEndCredits={Boolean(series.endCreditsUrl)}
            seriesThumbnailUrl={series.thumbnailUrl}
            onChanged={refetch}
          />
        </Section>

        <Section title="Series media">
          <div className="grid gap-4 lg:grid-cols-2">
            <ThumbnailCard slug={slug} series={series} onChanged={refetchSeries} />
            <EndCreditsCard slug={slug} series={series} onChanged={refetchSeries} />
          </div>
        </Section>

        {series.fullRecapUrl && (
          <Section
            title="Full recap"
            description="Rebuilt automatically whenever a chapter video changes."
          >
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Every rendered chapter, concatenated</CardTitle>
              </CardHeader>
              <CardContent>
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video src={series.fullRecapUrl} controls className="w-full rounded-md" />
              </CardContent>
            </Card>
          </Section>
        )}
      </div>
    </PageBody>
  )
}
