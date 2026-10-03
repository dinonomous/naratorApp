import { useEffect, useMemo, useRef, useState } from 'react'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { Check, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { useQueryParam } from '@/hooks/useQueryParam'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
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
  const router = useRouter()
  const sourceId = useQueryParam('sourceId')
  const externalId = useQueryParam('externalId')

  const [detail, setDetail] = useState<SourceSeriesDetails | null>(null)
  const [chapters, setChapters] = useState<SourceChapter[]>([])
  const [chaptersError, setChaptersError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const [existingSeries, setExistingSeries] = useState<Array<{ slug: string; title: string }>>([])
  const [mode, setMode] = useState<'existing' | 'new'>('existing')
  const [targetSlug, setTargetSlug] = useState('')
  const [newSlug, setNewSlug] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [creating, setCreating] = useState(false)

  const [selected, setSelected] = useState<Set<number>>(new Set())
  // Shift-click selects everything between this click and the last one. The
  // key state is read at pointer-down, before the checkbox reports its change.
  const lastClicked = useRef<number | null>(null)
  const shiftHeld = useRef(false)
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
      setChaptersError(null)
      // Independent: a failed detail lookup must not hide the chapter list, nor the reverse.
      const [series, chaptersData] = await Promise.allSettled([
        getTrpc().scrapers.getSeries.query({ sourceId, externalId }),
        getTrpc().scrapers.getChapters.query({ sourceId, externalId }),
      ])
      if (series.status === 'fulfilled') {
        setDetail(series.value)
        setNewSlug(toKebabCase(series.value.title))
        setNewTitle(series.value.title)
      } else {
        reportError('Failed to load series detail', series.reason)
      }
      if (chaptersData.status === 'fulfilled') {
        setChapters(chaptersData.value)
      } else {
        setChaptersError(chaptersData.reason instanceof Error ? chaptersData.reason.message : String(chaptersData.reason))
      }
      setLoading(false)
    }
    load()
  }, [sourceId, externalId])

  const allSelected = chapters.length > 0 && selected.size === chapters.length

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(chapters.map((c) => c.number)) : new Set())
  }

  const toggleAt = (index: number, checked: boolean) => {
    const from = shiftHeld.current && lastClicked.current !== null ? Math.min(lastClicked.current, index) : index
    const to = shiftHeld.current && lastClicked.current !== null ? Math.max(lastClicked.current, index) : index
    setSelected((prev) => {
      const next = new Set(prev)
      for (let i = from; i <= to; i++) {
        if (checked) next.add(chapters[i].number)
        else next.delete(chapters[i].number)
      }
      return next
    })
    lastClicked.current = index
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
      const slug = targetSlug
      toast.success(`Registered ${succeeded} chapter${succeeded === 1 ? '' : 's'}${failed > 0 ? `, ${failed} failed` : ''}`, {
        description: 'Pull their images from the series’ Chapters tab when you’re ready.',
        action: {
          label: 'Open series',
          onClick: () => router.push(`/library/series/chapters?slug=${encodeURIComponent(slug)}`),
        },
      })
    }
  }

  const targetTitle = useMemo(() => existingSeries.find((s) => s.slug === targetSlug)?.title, [existingSeries, targetSlug])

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
        <title>{`${detail?.title ?? 'Import'} — Narator`}</title>
      </Head>

      <PageHeader
        breadcrumbs={[{ label: 'Browse', href: '/browse' }, { label: detail?.title ?? 'Import' }]}
        title={detail?.title ?? 'Import chapters'}
      />

      <PageBody width="wide">
        {detail && (
          <div className="mb-5 flex gap-4">
            {detail.coverUrl ? (
              <img src={detail.coverUrl} alt="" className="aspect-3/4 w-24 shrink-0 rounded-lg border object-cover" />
            ) : (
              <div className="screentone aspect-3/4 w-24 shrink-0 rounded-lg border" />
            )}
            <div className="min-w-0 space-y-1.5">
              <p className="text-[12px] text-muted-foreground">
                {[detail.author, detail.state, detail.genres.join(', ')].filter(Boolean).join(' · ')}
              </p>
              {detail.description && (
                <p className="line-clamp-4 max-w-3xl text-[13px] leading-relaxed text-foreground/85" data-selectable>
                  {detail.description}
                </p>
              )}
            </div>
          </div>
        )}

        <div className="grid items-start gap-3 lg:grid-cols-[1fr_320px]">
          <Card className="gap-0 py-0">
            {loading ? (
              <LoadingState className="p-3" count={14} />
            ) : chapters.length === 0 ? (
              <div className="p-4">
                <EmptyState
                  title={chaptersError ? 'Could not load chapters' : 'No chapters found'}
                  description={chaptersError ?? 'This source returned an empty chapter list.'}
                />
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 border-b px-4 py-2.5">
                  <Checkbox id="select-all" checked={allSelected} onCheckedChange={(checked) => toggleAll(checked === true)} />
                  <Label htmlFor="select-all" className="cursor-pointer">
                    All {chapters.length} chapters
                  </Label>
                  <span className="ml-auto text-[12px] text-muted-foreground">
                    {selected.size > 0 ? `${selected.size} selected · ` : ''}Shift-click to select a range
                  </span>
                </div>

                <div className="custom-scrollbar max-h-[calc(100vh-22rem)] min-h-64 overflow-y-auto p-1.5">
                  {chapters.map((chapter, index) => (
                    <label
                      key={chapter.number}
                      onPointerDownCapture={(e) => (shiftHeld.current = e.shiftKey)}
                      onKeyDownCapture={(e) => (shiftHeld.current = e.shiftKey)}
                      className="flex h-9 cursor-pointer items-center gap-3 rounded-lg px-2.5 hover:bg-fill/60"
                    >
                      <Checkbox checked={selected.has(chapter.number)} onCheckedChange={(checked) => toggleAt(index, checked === true)} />
                      <span className="title-serif w-12 shrink-0 text-[14px]">{chapter.number}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">{chapter.title || '—'}</span>
                      <span className="shrink-0 text-[12px] text-faint">
                        {chapter.uploadDateMillis > 0 ? new Date(chapter.uploadDateMillis).toLocaleDateString() : ''}
                      </span>
                    </label>
                  ))}
                </div>
              </>
            )}
          </Card>

          <Card className="lg:sticky lg:top-0">
            <CardHeader>
              <CardTitle>Import into</CardTitle>
              <CardDescription>Registering records each chapter and its URL. Images are pulled per chapter afterwards.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-1 rounded-full bg-fill p-0.5">
                {(['existing', 'new'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`h-7 flex-1 rounded-full text-[12px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 ${
                      mode === m ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground'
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
                      <SelectValue placeholder="Pick a series" />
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
                    <p className="text-[12px] text-muted-foreground">No series stored yet — create one instead.</p>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="new-series-title">Title</Label>
                    <Input
                      id="new-series-title"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="Series title"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="new-series-slug">Slug</Label>
                    <Input
                      id="new-series-slug"
                      value={newSlug}
                      onChange={(e) => setNewSlug(e.target.value)}
                      placeholder="series-slug"
                      className="font-mono text-[12px]"
                    />
                    <p className="text-[12px] text-muted-foreground">
                      Lowercase and dashes. Linked to this source, so Sync chapters works on it later.
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={createSeries}
                    disabled={creating || !newSlug.trim() || !newTitle.trim()}
                    className="w-full"
                  >
                    {creating && <Loader2 className="animate-spin" />}
                    Create and use
                  </Button>
                </div>
              )}

              {targetSlug && mode === 'existing' && (
                <p className="flex items-center gap-1.5 text-[12px] text-success">
                  <Check className="size-3.5" /> Importing into {targetTitle || targetSlug}
                </p>
              )}

              <Button className="w-full" onClick={register} disabled={registering || selected.size === 0 || !targetSlug}>
                {registering && <Loader2 className="animate-spin" />}
                {progress ||
                  (selected.size === 0
                    ? 'Pick chapters to register'
                    : `Register ${selected.size} chapter${selected.size === 1 ? '' : 's'}`)}
              </Button>
            </CardContent>
          </Card>
        </div>
      </PageBody>
    </>
  )
}
