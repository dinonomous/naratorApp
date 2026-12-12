import Link from 'next/link'
import { ArrowRight, ChevronRight, Film } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import { Stat, ProgressBar } from '@/components/ui/stat'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout } from '@/components/series/SeriesLayout'
import { ChapterStateBadge } from '@/components/ChapterStateBadge'
import { SeriesJobCard } from '@/components/series/SeriesJobCard'
import { useChapters } from '@/hooks/useChapters'
import { useCharacters } from '@/hooks/useCharacters'
import { useSeriesStages } from '@/hooks/useSeriesStages'
import { useRunRefresh } from '@/hooks/useRunRefresh'
import { chapterState } from '@/lib/stages'

/**
 * Series landing page: where the series stands, what is waiting on the user,
 * and the shortest route back into what was last being worked on.
 */
export default function SeriesOverviewPage() {
  return <SeriesLayout backdrop>{({ slug }) => <Overview slug={slug} />}</SeriesLayout>
}

function Overview({ slug }: { slug: string }) {
  const { chapters, loading, refetch: refetchChapters } = useChapters(slug)
  const { characters, refetch: refetchCharacters } = useCharacters(slug)
  useRunRefresh(slug, refetchChapters, refetchCharacters)
  const { stages } = useSeriesStages(slug, chapters)

  const withImage = chapters.filter((c) => c.hasRawImage)
  const rendered = chapters.filter((c) => c.videoUrl)
  const states = new Map(
    withImage.map((c) => [c.id, chapterState(stages[c.id] ?? {}, { hasImage: true, complete: c.status === 'complete' })]),
  )
  const done = withImage.filter((c) => states.get(c.id)?.label === 'Done')

  // What is waiting on the user (a checkpoint, a failure) or moving right now.
  const needsYou = withImage
    .filter((c) => states.get(c.id)?.needsYou || states.get(c.id)?.running)
    .sort((a, b) => b.chapterNumber - a.chapterNumber)
    .slice(0, 8)

  // Most recent first — the chapter last worked on is the one most likely wanted.
  const recent = [...withImage].sort((a, b) => b.chapterNumber - a.chapterNumber).slice(0, 6)
  const chapterHref = (n: number) => `/library/chapter?slug=${encodeURIComponent(slug)}&chapter=${n}`

  return (
    <PageBody>
      <div className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Chapters" value={chapters.length} hint={`${withImage.length} pulled`} />
          <Stat label="Done" value={done.length} hint={<ProgressBar value={done.length} total={chapters.length || 1} className="mt-1" />} />
          <Stat label="Rendered videos" value={rendered.length} />
          <Stat label="Cast" value={characters.length} />
        </div>

        <Section title="Make the video" description="Runs the chapters one after another. A face check pauses it for you.">
          <SeriesJobCard slug={slug} chapters={withImage} />
        </Section>

        {needsYou.length > 0 && (
          <Section title="Needs you" description="Chapters stopped for a review, failed, or running now.">
            <div className="divide-y overflow-hidden rounded-xl border">
              {needsYou.map((c) => {
                const state = states.get(c.id)!
                return (
                  <Link
                    key={c.id}
                    href={chapterHref(c.chapterNumber)}
                    className="group flex items-center gap-3 bg-card px-4 py-2.5 outline-none transition-colors hover:bg-fill/60 focus-visible:bg-fill"
                  >
                    <span className="title-serif w-24 shrink-0 text-[15px]">Chapter {c.chapterNumber}</span>
                    <ChapterStateBadge state={state} />
                    <ChevronRight className="ml-auto size-4 text-faint group-hover:text-foreground" />
                  </Link>
                )
              })}
            </div>
          </Section>
        )}

        <Section
          title="Recent chapters"
          actions={
            <Button variant="secondary" size="sm" asChild>
              <Link href={`/library/series/chapters?slug=${encodeURIComponent(slug)}`}>
                All chapters <ArrowRight />
              </Link>
            </Button>
          }
        >
          {loading ? (
            <LoadingState shape="cards" />
          ) : recent.length === 0 ? (
            <EmptyState
              icon={Film}
              title="Nothing to open yet"
              description="A chapter needs its image pulled before the pipeline can run on it."
              action={
                <Button size="sm" asChild>
                  <Link href={`/library/series/chapters?slug=${encodeURIComponent(slug)}`}>Go to chapters</Link>
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {recent.map((c) => {
                const state = states.get(c.id)!
                return (
                  <Link
                    key={c.id}
                    href={chapterHref(c.chapterNumber)}
                    className="flex flex-col gap-2.5 rounded-xl border bg-card p-3 outline-none transition-colors hover:border-input focus-visible:ring-2 focus-visible:ring-ring/60"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="title-serif text-[16px]">Chapter {c.chapterNumber}</span>
                      <ChapterStateBadge state={state} />
                    </div>
                    <p className="line-clamp-3 text-[12px] leading-relaxed text-muted-foreground">{c.summary || 'No summary yet.'}</p>
                  </Link>
                )
              })}
            </div>
          )}
        </Section>
      </div>
    </PageBody>
  )
}
