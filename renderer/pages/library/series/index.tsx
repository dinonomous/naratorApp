import Link from 'next/link'
import { ArrowRight, Film, Video } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { Stat, ProgressBar } from '@/components/ui/stat'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout } from '@/components/series/SeriesLayout'
import { statusVariant } from '@/components/series/ChaptersSection'
import { useChapters } from '@/hooks/useChapters'
import { useCharacters } from '@/hooks/useCharacters'

/**
 * Series landing page: where the series stands, and the shortest route back
 * into whatever was last being worked on. Everything editable lives on a
 * sibling tab.
 */
export default function SeriesOverviewPage() {
  return (
    <SeriesLayout>
      {({ slug, series }) => <Overview slug={slug} fullRecapUrl={series.fullRecapUrl} />}
    </SeriesLayout>
  )
}

function Overview({ slug, fullRecapUrl }: { slug: string; fullRecapUrl: string | null }) {
  const { chapters, loading } = useChapters(slug)
  const { characters } = useCharacters(slug)

  const withImage = chapters.filter((c) => c.rawImageUrl)
  const rendered = chapters.filter((c) => c.videoUrl)
  const complete = chapters.filter((c) => c.status === 'complete')

  // Most recent first — the chapter you were last working on is the one you
  // most likely want to reopen.
  const recent = [...withImage].sort((a, b) => b.chapterNumber - a.chapterNumber).slice(0, 6)

  return (
    <PageBody>
      <div className="space-y-8">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="Chapters" value={chapters.length} hint={`${withImage.length} with images`} />
          <Stat
            label="Pipeline complete"
            value={complete.length}
            hint={
              <ProgressBar value={complete.length} total={chapters.length || 1} className="mt-1" />
            }
          />
          <Stat label="Rendered videos" value={rendered.length} />
          <Stat label="Characters" value={characters.length} />
        </div>

        <Section
          title="Recent chapters"
          actions={
            <Button variant="outline" size="sm" asChild>
              <Link href={`/library/series/chapters?slug=${encodeURIComponent(slug)}`}>
                All chapters <ArrowRight className="ml-1 size-3" />
              </Link>
            </Button>
          }
        >
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : recent.length === 0 ? (
            <EmptyState
              icon={Film}
              title="Nothing to open yet"
              description="Chapters need their raw image pulled before the pipeline can run on them."
              action={
                <Button size="sm" asChild>
                  <Link href={`/library/series/chapters?slug=${encodeURIComponent(slug)}`}>
                    Go to chapters
                  </Link>
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {recent.map((c) => (
                <Link
                  key={c.id}
                  href={`/library/chapter?slug=${encodeURIComponent(slug)}&chapter=${c.chapterNumber}`}
                  className="rounded-lg border bg-card p-4 outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">Chapter {c.chapterNumber}</span>
                    <Badge variant={statusVariant(c.status)}>{c.status}</Badge>
                  </div>
                  <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">
                    {c.summary || 'No summary yet.'}
                  </p>
                  <div className="mt-3 flex items-center gap-3 text-xs text-muted-foreground">
                    <span>{c.panelCount} panels</span>
                    {c.videoUrl && (
                      <span className="flex items-center gap-1 text-success">
                        <Video className="size-3" /> rendered
                      </span>
                    )}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </Section>

        {fullRecapUrl && (
          <Section title="Full recap">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Every rendered chapter, concatenated</CardTitle>
              </CardHeader>
              <CardContent>
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <video src={fullRecapUrl} controls className="w-full rounded-md" />
              </CardContent>
            </Card>
          </Section>
        )}
      </div>
    </PageBody>
  )
}
