import { useState } from 'react'
import { Play, Stamp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { ChapterRangesSection } from '@/components/series/videos/ChapterRangesSection'
import { useChapters } from '@/hooks/useChapters'
import { useChapterRanges } from '@/hooks/useChapterRanges'
import { useRunRefresh } from '@/hooks/useRunRefresh'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'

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
  // A chapter video carries the watermark it was rendered with; a changed setting leaves it out of date.
  const { data: mark } = useQuery(() => getTrpc().video.watermark.get.query(), [], null)
  const staleMark = mark ? chapters.filter((c) => c.videoUrl && (c.videoWatermark ?? '') !== mark.key) : []

  return (
    <PageBody width="wide">
      <div className="space-y-4">
        {staleMark.length > 0 && (
          <div className="flex items-start gap-3 rounded-xl border bg-card px-4 py-2.5">
            <Stamp className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="text-[12px] text-muted-foreground">
              <span className="font-medium text-primary">
                {staleMark.length} chapter video{staleMark.length === 1 ? ' doesn’t' : 's don’t'} carry the current watermark
              </span>{' '}
              (chapter{staleMark.length === 1 ? '' : 's'} {numberRanges(staleMark.map((c) => c.chapterNumber))}). Re-run their video stage
              to update them before rendering a range.
            </p>
          </div>
        )}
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

/** [1,2,3,5,7,8] → "1–3, 5, 7–8". */
function numberRanges(nums: number[]): string {
  const sorted = [...nums].sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]
    while (sorted[i + 1] === sorted[i] + 1) i++
    parts.push(start === sorted[i] ? `${start}` : `${start}–${sorted[i]}`)
  }
  return parts.join(', ')
}
