import { useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import { Check, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useQueryParam } from '@/hooks/useQueryParam'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState } from '@/components/ui/empty-state'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { PageBody, PageHeader } from '@/components/layout/Page'

type SourceSeriesDetails = RouterOutputs['scrapers']['getSeries']
type SourceChapter = RouterOutputs['scrapers']['getChapters'][number]

function toKebabCase(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Import step: pick a destination series (existing or new), pick chapters,
 * register them. Registering only records the chapter and its source URL —
 * the images are pulled later, per chapter, from the series' chapters tab.
 */
export default function BrowseSeriesPage() {
  const sourceId = useQueryParam('sourceId')
  const externalId = useQueryParam('externalId')

  const [detail, setDetail] = useState<SourceSeriesDetails | null>(null)
  const [chapters, setChapters] = useState<SourceChapter[]>([])
  const [loading, setLoading] = useState(false)

  const [existingSeries, setExistingSeries] = useState<Array<{ slug: string; title: string }>>([])
  const [mode, setMode] = useState<'existing' | 'new'>('existing')
  const [targetSlug, setTargetSlug] = useState('')
  const [newSlug, setNewSlug] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [creating, setCreating] = useState(false)

  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [registering, setRegistering] = useState(false)
  const [progress, setProgress] = useState('')

  useEffect(() => {
    getTrpc()
      .series.list.query()
      .then((list) => setExistingSeries(list.map((s) => ({ slug: s.slug, title: s.title }))))
      .catch((err) => toast.error('Failed to load series', { description: String(err) }))
  }, [])

  useEffect(() => {
    if (!sourceId || !externalId) return
    const load = async () => {
      setLoading(true)
      try {
        const [series, chaptersData] = await Promise.all([
          getTrpc().scrapers.getSeries.query({ sourceId, externalId }),
          getTrpc().scrapers.getChapters.query({ sourceId, externalId }),
        ])
        setDetail(series)
        setChapters(chaptersData)
        setNewSlug(toKebabCase(series.title))
        setNewTitle(series.title)
      } catch (err) {
        toast.error('Failed to load series detail', { description: String(err) })
      } finally {
        setLoading(false)
      }
    }
    load()
  }, [sourceId, externalId])

  const allSelected = chapters.length > 0 && selected.size === chapters.length

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(chapters.map((c) => c.number)) : new Set())
  }

  const toggleOne = (number: number, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (checked) next.add(number)
      else next.delete(number)
      return next
    })
  }

  const createSeries = async () => {
    if (!newSlug.trim() || !newTitle.trim()) {
      toast.error('Enter both slug and title')
      return
    }
    setCreating(true)
    try {
      const created = await getTrpc().series.create.mutate({
        slug: newSlug,
        title: newTitle,
        sourceId,
        sourceExternalId: externalId,
      })
      setExistingSeries((prev) => [...prev, { slug: created.slug, title: created.title }])
      setTargetSlug(created.slug)
      setMode('existing')
      toast.success('Series created — it is now the import target')
    } catch (err) {
      toast.error('Failed to create series', { description: String(err) })
    } finally {
      setCreating(false)
    }
  }

  const register = async () => {
    if (!targetSlug) {
      toast.error('Pick a target series first')
      return
    }
    if (selected.size === 0) {
      toast.error('Pick at least one chapter')
      return
    }

    const numbers = Array.from(selected).sort((a, b) => a - b)
    setRegistering(true)
    let succeeded = 0
    let failed = 0

    try {
      for (let i = 0; i < numbers.length; i++) {
        const chapter = chapters.find((c) => c.number === numbers[i])
        if (!chapter) continue
        setProgress(`Registering ${i + 1}/${numbers.length}…`)
        try {
          await getTrpc().chapters.register.mutate({
            seriesSlug: targetSlug,
            chapterNumber: chapter.number,
            sourceUrl: chapter.viewerUrl,
          })
          succeeded++
        } catch (err) {
          toast.error(`Failed to register chapter ${numbers[i]}`, {
            description: err instanceof Error ? err.message : String(err),
          })
          failed++
        }
      }
    } finally {
      setRegistering(false)
      setProgress('')
      setSelected(new Set())
      toast.success(`Registered ${succeeded} chapter(s)${failed > 0 ? `, ${failed} failed` : ''}`, {
        description: 'Pull their images from the series’ Chapters tab when you’re ready.',
      })
    }
  }

  const targetTitle = useMemo(
    () => existingSeries.find((s) => s.slug === targetSlug)?.title,
    [existingSeries, targetSlug],
  )

  if (!sourceId || !externalId) {
    return (
      <PageBody>
        <EmptyState title="Missing source or series" description="Go back to Browse and pick a series." />
      </PageBody>
    )
  }

  return (
    <>
      <Head>
        <title>{`${detail?.title ?? 'Import'} — naratorApp`}</title>
      </Head>

      <PageHeader
        breadcrumbs={[{ label: 'Browse', href: '/browse' }, { label: detail?.title ?? 'Import' }]}
        title={detail?.title ?? 'Import chapters'}
        description={
          targetSlug
            ? `Importing into ${targetTitle || targetSlug}.`
            : 'Pick where these chapters should land, then choose which to register.'
        }
        actions={
          <Button
            onClick={register}
            disabled={registering || selected.size === 0 || !targetSlug}
          >
            {registering && <Loader2 className="mr-1 size-4 animate-spin" />}
            {progress || `Register ${selected.size} selected`}
          </Button>
        }
      />

      <PageBody width="wide">
        <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Chapters {chapters.length > 0 && `(${chapters.length})`}
                </CardTitle>
                <CardDescription>
                  Registering records the chapter and its URL. Images are pulled per chapter
                  afterwards.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {loading ? (
                  <div className="flex justify-center py-12">
                    <Loader2 className="size-5 animate-spin text-muted-foreground" />
                  </div>
                ) : chapters.length === 0 ? (
                  <EmptyState title="No chapters found" description="This source returned an empty chapter list." />
                ) : (
                  <>
                    <div className="flex items-center gap-2 border-b pb-3">
                      <Checkbox
                        id="select-all"
                        checked={allSelected}
                        onCheckedChange={(checked) => toggleAll(checked === true)}
                      />
                      <Label htmlFor="select-all" className="cursor-pointer text-sm font-medium">
                        Select all ({chapters.length})
                      </Label>
                      {selected.size > 0 && (
                        <Badge variant="info" className="ml-auto">
                          {selected.size} selected
                        </Badge>
                      )}
                    </div>

                    <div className="max-h-[28rem] space-y-1 overflow-y-auto custom-scrollbar pr-1">
                      {chapters.map((chapter) => (
                        <label
                          key={chapter.number}
                          className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-accent/40"
                        >
                          <Checkbox
                            checked={selected.has(chapter.number)}
                            onCheckedChange={(checked) => toggleOne(chapter.number, checked === true)}
                          />
                          <span className="w-16 shrink-0 text-sm font-medium">
                            #{chapter.number}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                            {chapter.title || '—'}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {chapter.uploadDateMillis > 0
                              ? new Date(chapter.uploadDateMillis).toLocaleDateString()
                              : ''}
                          </span>
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Import into</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex gap-1 rounded-md border p-1">
                  {(['existing', 'new'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMode(m)}
                      className={`flex-1 rounded px-3 py-1.5 text-sm ${
                        mode === m
                          ? 'bg-accent text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {m === 'existing' ? 'Existing series' : 'New series'}
                    </button>
                  ))}
                </div>

                {mode === 'existing' ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="series-select">Series</Label>
                    <Select value={targetSlug} onValueChange={setTargetSlug}>
                      <SelectTrigger id="series-select" className="w-full">
                        <SelectValue placeholder="Select a series…" />
                      </SelectTrigger>
                      <SelectContent>
                        {existingSeries.map((s) => (
                          <SelectItem key={s.slug} value={s.slug}>
                            {s.title || s.slug}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {existingSeries.length === 0 && (
                      <p className="text-xs text-muted-foreground">
                        No series stored yet — create one instead.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="new-series-slug">Slug</Label>
                      <Input
                        id="new-series-slug"
                        value={newSlug}
                        onChange={(e) => setNewSlug(e.target.value)}
                        placeholder="series-slug"
                      />
                      <p className="text-xs text-muted-foreground">Lowercase and dashes only.</p>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="new-series-title">Title</Label>
                      <Input
                        id="new-series-title"
                        value={newTitle}
                        onChange={(e) => setNewTitle(e.target.value)}
                        placeholder="Series Title"
                      />
                    </div>
                    <Button
                      onClick={createSeries}
                      disabled={creating || !newSlug.trim() || !newTitle.trim()}
                      className="w-full"
                    >
                      {creating && <Loader2 className="mr-1 size-4 animate-spin" />}
                      Create and use
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      A series created here is linked to this source, so “Sync chapters” will work
                      on it later.
                    </p>
                  </div>
                )}

                {targetSlug && mode === 'existing' && (
                  <p className="flex items-center gap-1.5 text-xs text-success">
                    <Check className="size-3.5" /> Ready to import
                  </p>
                )}
              </CardContent>
            </Card>

            {detail && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Source details</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {detail.coverUrl && (
                    <img
                      src={detail.coverUrl}
                      alt=""
                      className="aspect-[3/4] w-28 rounded-md border object-cover"
                    />
                  )}
                  <dl className="space-y-1.5 text-sm">
                    {detail.author && (
                      <div className="flex gap-2">
                        <dt className="w-16 shrink-0 text-muted-foreground">Author</dt>
                        <dd>{detail.author}</dd>
                      </div>
                    )}
                    {detail.state && (
                      <div className="flex gap-2">
                        <dt className="w-16 shrink-0 text-muted-foreground">Status</dt>
                        <dd>{detail.state}</dd>
                      </div>
                    )}
                    {detail.genres.length > 0 && (
                      <div className="flex gap-2">
                        <dt className="w-16 shrink-0 text-muted-foreground">Genres</dt>
                        <dd>{detail.genres.join(', ')}</dd>
                      </div>
                    )}
                  </dl>
                  {detail.description && (
                    <p className="text-sm text-muted-foreground" data-selectable>
                      {detail.description}
                    </p>
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      </PageBody>
    </>
  )
}
