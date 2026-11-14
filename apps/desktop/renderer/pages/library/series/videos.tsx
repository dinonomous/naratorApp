import { useEffect, useRef, useState } from 'react'
import { Loader2, Play, RefreshCw, Square, Stamp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { ChapterRangesSection } from '@/components/series/videos/ChapterRangesSection'
import { useChapters } from '@/hooks/useChapters'
import { useChapterRanges } from '@/hooks/useChapterRanges'
import { useRunRefresh } from '@/hooks/useRunRefresh'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'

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
        <FullRecap slug={slug} />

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

/** The series' one video of every rendered chapter. Built on request: joining copies the streams, so it takes seconds. */
function FullRecap({ slug }: { slug: string }) {
  const { data: recap, refetch } = useQuery(() => getTrpc().fullRecap.status.query(slug), [slug], null)
  const [open, setOpen] = useState(false)
  const stopping = useRef(false)
  const busy = recap?.status === 'rendering'

  // Another tab or a restart may leave it rendering; follow it until it stops.
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(refetch, 2000)
    return () => clearInterval(timer)
  }, [busy, refetch])

  if (!recap || recap.rendered === 0) return null

  const render = async () => {
    stopping.current = false
    const done = getTrpc().fullRecap.render.mutate(slug)
    setTimeout(refetch, 300) // the row says 'rendering' as soon as it starts
    try {
      await done
    } catch (err) {
      if (!stopping.current) reportError('Failed to build the full recap', err)
    } finally {
      refetch()
    }
  }
  const stop = async () => {
    stopping.current = true
    try {
      await getTrpc().fullRecap.cancel.mutate(slug)
    } catch (err) {
      reportError('Failed to stop the full recap', err)
    }
  }

  const note = busy
    ? `Joining ${recap.rendered} chapter video${recap.rendered === 1 ? '' : 's'}…`
    : !recap.url
      ? `Not built yet. Joins all ${recap.rendered} rendered chapters into one video.`
      : recap.status === 'failed'
        ? 'The last build failed; this is the previous one.'
        : recap.stale
          ? 'Out of date: chapter videos have changed since it was built.'
          : `All ${recap.rendered} rendered chapters in one video.`

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center gap-3 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-primary">Full recap</p>
          <p className="text-[12px] text-muted-foreground">{note}</p>
        </div>
        {recap.url && !busy && (
          <Button size="sm" variant="secondary" onClick={() => setOpen((v) => !v)}>
            <Play className="fill-current" />
            {open ? 'Hide' : 'Play'}
          </Button>
        )}
        {busy ? (
          <Button size="sm" variant="secondary" onClick={stop}>
            <Loader2 className="animate-spin" />
            <Square className="fill-current" />
            Stop
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={render}>
            <RefreshCw />
            {recap.url ? 'Re-render' : 'Render'}
          </Button>
        )}
      </div>
      {open && recap.url && !busy && <video src={recap.url} controls autoPlay className="aspect-video w-full bg-black" />}
    </div>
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
