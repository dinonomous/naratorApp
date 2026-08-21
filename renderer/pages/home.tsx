import { useMemo, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { Library, Loader2, Plus, Search, Video } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { ProgressBar } from '@/components/ui/stat'
import { PageBody, PageHeader } from '@/components/layout/Page'
import { useSeriesList } from '@/hooks/useSeries'
import { getTrpc } from '@/lib/trpc'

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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return series
    return series.filter(
      (s) => s.title.toLowerCase().includes(q) || s.slug.toLowerCase().includes(q),
    )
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
        <title>Library — naratorApp</title>
      </Head>

      <PageHeader
        title="Library"
        description="Every series stored locally."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/browse">
                <Search className="mr-1 size-4" /> Browse sources
              </Link>
            </Button>
            <Button onClick={() => setShowAddForm((v) => !v)}>
              <Plus className="mr-1 size-4" /> New series
            </Button>
          </>
        }
      />

      <PageBody width="wide">
        <div className="space-y-6">
          {showAddForm && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">New series</CardTitle>
                <CardDescription>
                  Create an empty series to add chapters to. To pull one from a source with its
                  chapter list, use Browse instead.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="new-slug">Slug</Label>
                    <Input
                      id="new-slug"
                      placeholder="the-mafia-nanny"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value)}
                    />
                    {slug && !slugValid ? (
                      <p className="text-xs text-destructive">
                        Must start with a letter or number, then only lowercase letters, numbers,
                        underscores, or hyphens.
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Permanent identifier used in URLs and on disk.
                      </p>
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
                    {creating && <Loader2 className="mr-1 size-4 animate-spin" />}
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
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : series.length === 0 ? (
            <EmptyState
              icon={Library}
              title="No series yet"
              description="Import one from a source, or create an empty series and add chapters by URL."
              action={
                <Button asChild>
                  <Link href="/browse">
                    <Search className="mr-1 size-4" /> Browse sources
                  </Link>
                </Button>
              }
            />
          ) : filtered.length === 0 ? (
            <EmptyState title="No matches" description={`Nothing matches “${query}”.`} />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {filtered.map((s) => (
                <Link
                  key={s.slug}
                  href={`/library/series?slug=${encodeURIComponent(s.slug)}`}
                  className="group flex flex-col overflow-hidden rounded-lg border bg-card outline-none hover:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {s.thumbnailUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={s.thumbnailUrl}
                      alt=""
                      className="aspect-video w-full object-cover"
                    />
                  ) : (
                    <div className="flex aspect-video w-full items-center justify-center bg-muted text-xs text-muted-foreground">
                      No thumbnail
                    </div>
                  )}

                  <div className="flex flex-1 flex-col gap-2 p-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{s.title || s.slug}</p>
                      <p className="truncate font-mono text-xs text-muted-foreground">{s.slug}</p>
                    </div>

                    <div className="mt-auto space-y-1.5 pt-1">
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>
                          {s.chapterCount} chapter{s.chapterCount === 1 ? '' : 's'}
                        </span>
                        {s.renderedCount > 0 && (
                          <span className="flex items-center gap-1">
                            <Video className="size-3" />
                            {s.renderedCount}
                          </span>
                        )}
                      </div>
                      {s.chapterCount > 0 && (
                        <ProgressBar value={s.completeCount} total={s.chapterCount} />
                      )}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </PageBody>
    </>
  )
}
