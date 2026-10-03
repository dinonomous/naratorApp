import { useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { Library, Loader2, Plus, Search } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import { ProgressBar } from '@/components/ui/stat'
import { PageBody, PageHeader } from '@/components/layout/Page'
import { SeriesImage } from '@/components/series/SeriesImage'
import { useSeriesList } from '@/hooks/useSeries'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/

export default function LibraryPage() {
  const router = useRouter()
  const { series, loading, refetch } = useSeriesList()

  const [query, setQuery] = useState('')
  const [showAddForm, setShowAddForm] = useState(false)
  const [slug, setSlug] = useState('')
  const [title, setTitle] = useState('')
  const [creating, setCreating] = useState(false)

  const normalizedSlug = slug.trim().toLowerCase().replace(/\s+/g, '_')
  const slugValid = SLUG_RE.test(normalizedSlug)

  // Series made before covers were stored: download theirs once, then reload the grid.
  useEffect(() => {
    const missing = series.filter((s) => s.sourceId && !s.coverUrl)
    if (missing.length === 0) return
    Promise.all(missing.map((s) => getTrpc().series.ensureCover.mutate(s.slug)))
      .then(refetch)
      .catch((err) => reportError('Could not download series covers', err, { toast: false }))
  }, [series.length]) // eslint-disable-line react-hooks/exhaustive-deps -- once per load, not per refetch

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return series
    return series.filter((s) => s.title.toLowerCase().includes(q) || s.slug.toLowerCase().includes(q))
  }, [series, query])

  const createSeries = async () => {
    if (!slugValid) return
    setCreating(true)
    try {
      await getTrpc().series.create.mutate({
        slug: normalizedSlug,
        title: title.trim() || undefined,
      })
      await refetch()
      toast.success(`Created ${normalizedSlug}`)
      router.push(`/library/series?slug=${encodeURIComponent(normalizedSlug)}`)
    } catch (err) {
      toast.error('Failed to create series', { description: String(err) })
    } finally {
      setCreating(false)
    }
  }

  return (
    <>
      <Head>
        <title>Library — Narator</title>
      </Head>

      <PageHeader
        title="Library"
        description="Every series stored locally."
        actions={
          <>
            <Button variant="secondary" asChild>
              <Link href="/browse">
                <Search /> Browse sources
              </Link>
            </Button>
            <Button onClick={() => setShowAddForm((v) => !v)}>
              <Plus /> New series
            </Button>
          </>
        }
      />

      <PageBody width="wide">
        <div className="space-y-6">
          {showAddForm && (
            <Card>
              <CardHeader>
                <CardTitle>New series</CardTitle>
                <CardDescription>
                  Create an empty series to add chapters to. To pull one from a source with its chapter list, use Browse instead.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="new-slug">Slug</Label>
                    <Input id="new-slug" placeholder="the-mafia-nanny" value={slug} onChange={(e) => setSlug(e.target.value)} />
                    {slug && !slugValid ? (
                      <p className="text-xs text-destructive">
                        Must start with a letter or number, then only lowercase letters, numbers, underscores, or hyphens.
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">Permanent identifier used in URLs and on disk.</p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="new-title">Title</Label>
                    <Input
                      id="new-title"
                      placeholder="The Mafia Nanny (optional)"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button onClick={createSeries} disabled={!slugValid || creating}>
                    {creating && <Loader2 className="animate-spin" />}
                    Create series
                  </Button>
                  <Button variant="ghost" onClick={() => setShowAddForm(false)}>
                    Cancel
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}

          {series.length > 3 && (
            <div className="relative max-w-sm">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter series…"
                aria-label="Filter series"
                className="pl-9"
              />
            </div>
          )}

          {loading ? (
            <LoadingState shape="wide" />
          ) : series.length === 0 ? (
            <EmptyState
              icon={Library}
              title="No series yet"
              description="Import one from a source, or create an empty series and add chapters by URL."
              action={
                <Button asChild>
                  <Link href="/browse">
                    <Search /> Browse sources
                  </Link>
                </Button>
              }
            />
          ) : filtered.length === 0 ? (
            <EmptyState title="No matches" description={`Nothing matches “${query}”.`} />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filtered.map((s) => {
                const title = s.title || s.slug
                return (
                  <Link
                    key={s.slug}
                    href={`/library/series?slug=${encodeURIComponent(s.slug)}`}
                    className="group flex flex-col overflow-hidden rounded-xl border bg-card outline-none transition-colors hover:border-input focus-visible:ring-2 focus-visible:ring-ring/60"
                  >
                    <SeriesImage
                      series={s}
                      // No image at all: a printed-page placeholder with the title's initial.
                      fallback={
                        <div className="screentone flex aspect-video w-full items-center justify-center border-b">
                          <span className="title-serif text-[44px] text-muted-foreground/70">{title.charAt(0).toUpperCase()}</span>
                        </div>
                      }
                    />

                    <div className="flex flex-1 flex-col gap-2.5 p-3">
                      <p className="title-serif truncate text-[15px] leading-snug">{title}</p>
                      <div className="mt-auto space-y-1.5">
                        <div className="flex items-center justify-between text-[12px] text-muted-foreground">
                          <span>
                            {s.chapterCount === 0
                              ? 'No chapters yet'
                              : `${s.completeCount} of ${s.chapterCount} chapter${s.chapterCount === 1 ? '' : 's'} done`}
                          </span>
                          {s.renderedCount > 0 && <span>{s.renderedCount} rendered</span>}
                        </div>
                        {s.chapterCount > 0 && <ProgressBar value={s.completeCount} total={s.chapterCount} />}
                      </div>
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </div>
      </PageBody>
    </>
  )
}
