import { useMemo, useState } from 'react'
import { Download, Film, ImagePlus, Loader2, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Chapter = RouterOutputs['chapters']['list'][number]
type ChapterRange = RouterOutputs['chapterRanges']['list'][number]

function statusVariant(status: string): 'success' | 'secondary' | 'warning' | 'destructive' {
  if (status === 'complete') return 'success'
  if (status === 'rendering') return 'warning'
  if (status === 'failed') return 'destructive'
  return 'secondary'
}

type ChapterRangesSectionProps = {
  ranges: ChapterRange[]
  chapters: Chapter[]
  loading: boolean
  seriesSlug: string
  hasEndCredits: boolean
  onChanged: () => void | Promise<void>
}

/**
 * Groups a series' already-rendered chapters into their own upload-length
 * video — "Chapters 7-12" as one unit, separate from the per-chapter video
 * and the series' single all-chapters full recap. Only chapters with a
 * rendered video can be picked: a range concats existing chapter videos, it
 * doesn't render from panels itself.
 */
export function ChapterRangesSection({
  ranges,
  chapters,
  loading,
  seriesSlug,
  hasEndCredits,
  onChanged,
}: ChapterRangesSectionProps) {
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [label, setLabel] = useState('')
  const [labelTouched, setLabelTouched] = useState(false)
  const [creating, setCreating] = useState(false)
  const [renderingId, setRenderingId] = useState<number | null>(null)
  const [outroDrafts, setOutroDrafts] = useState<Record<number, string>>({})
  const [generatingOutroId, setGeneratingOutroId] = useState<number | null>(null)
  const [savingOutroId, setSavingOutroId] = useState<number | null>(null)
  const [thumbLabelDrafts, setThumbLabelDrafts] = useState<Record<number, string>>({})
  const [generatingThumbId, setGeneratingThumbId] = useState<number | null>(null)

  const outroValue = (r: ChapterRange) => outroDrafts[r.id] ?? r.outroText ?? ''
  const outroDirty = (r: ChapterRange) => outroValue(r) !== (r.outroText ?? '')

  // The range's own label ("Chapters 7-12") is the default now that this text
  // is drawn INTO the image rather than stamped on as a "PT 2" corner badge —
  // matches the server's fallback chain in chapterRanges.generateThumbnail.
  const thumbLabelValue = (r: ChapterRange) =>
    thumbLabelDrafts[r.id] ?? r.label ?? r.partLabel ?? ''

  const generateThumbnail = async (r: ChapterRange) => {
    setGeneratingThumbId(r.id)
    try {
      const updated = await getTrpc().chapterRanges.generateThumbnail.mutate({
        id: r.id,
        label: thumbLabelValue(r).trim(),
      })
      setThumbLabelDrafts((prev) => ({ ...prev, [r.id]: updated.partLabel ?? '' }))
      await onChanged()
      toast.success('Thumbnail generated for this range')
    } catch (err) {
      toast.error('Failed to generate thumbnail', { description: String(err) })
    } finally {
      setGeneratingThumbId(null)
    }
  }

  const downloadThumbnail = async (r: ChapterRange) => {
    if (!r.thumbnailAssetId) return
    try {
      const result = await getTrpc().files.saveAs.mutate({
        assetId: r.thumbnailAssetId,
        suggestedName: `${(r.label || 'range').replace(/\s+/g, '-')}-thumbnail`,
      })
      if (result.saved) toast.success('Thumbnail saved')
    } catch (err) {
      toast.error('Failed to save thumbnail', { description: String(err) })
    }
  }

  const generateOutro = async (id: number) => {
    setGeneratingOutroId(id)
    try {
      const updated = await getTrpc().chapterRanges.generateOutro.mutate(id)
      setOutroDrafts((prev) => ({ ...prev, [id]: updated.outroText ?? '' }))
      toast.success('Outro generated — review before rendering')
    } catch (err) {
      toast.error('Failed to generate outro', { description: String(err) })
    } finally {
      setGeneratingOutroId(null)
    }
  }

  const saveOutro = async (id: number) => {
    setSavingOutroId(id)
    try {
      await getTrpc().chapterRanges.update.mutate({ id, outroText: outroDrafts[id] ?? '' })
      await onChanged()
      toast.success('Outro saved')
    } catch (err) {
      toast.error('Failed to save outro', { description: String(err) })
    } finally {
      setSavingOutroId(null)
    }
  }

  const readyChapters = chapters.filter((c) => c.videoUrl)

  const suggestedLabel = useMemo(() => {
    const nums = chapters.filter((c) => selected.has(c.id)).map((c) => c.chapterNumber)
    if (nums.length === 0) return ''
    const min = Math.min(...nums)
    const max = Math.max(...nums)
    return min === max ? `Chapter ${min}` : `Chapters ${min}-${max}`
  }, [chapters, selected])

  const toggle = (chapterId: number, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (checked) next.add(chapterId)
      else next.delete(chapterId)
      return next
    })
  }

  const createRange = async () => {
    if (selected.size === 0) return
    setCreating(true)
    try {
      // Preserve chapter order regardless of pick order — the concat plays in this order.
      const chapterIds = chapters.filter((c) => selected.has(c.id)).map((c) => c.id)
      await getTrpc().chapterRanges.create.mutate({
        seriesSlug,
        chapterIds,
        label: labelTouched ? label.trim() : undefined,
      })
      setSelected(new Set())
      setLabel('')
      setLabelTouched(false)
      await onChanged()
      toast.success('Range created — render it to build the video')
    } catch (err) {
      toast.error('Failed to create range', { description: String(err) })
    } finally {
      setCreating(false)
    }
  }

  const renderRange = async (id: number) => {
    setRenderingId(id)
    try {
      await getTrpc().chapterRanges.render.mutate(id)
      await onChanged()
      toast.success('Range video rendered')
    } catch (err) {
      toast.error('Failed to render range', { description: String(err) })
    } finally {
      setRenderingId(null)
    }
  }

  const deleteRange = async (id: number) => {
    try {
      await getTrpc().chapterRanges.remove.mutate(id)
      await onChanged()
      toast.success('Range deleted')
    } catch (err) {
      toast.error('Failed to delete range', { description: String(err) })
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">New range</CardTitle>
          <CardDescription>
            Pick the chapters to concatenate. Only chapters that already have a rendered video can
            be picked — a range joins existing videos, it doesn&apos;t render from panels.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {readyChapters.length === 0 ? (
            <EmptyState
              icon={Film}
              title="No rendered chapters yet"
              description="Run the pipeline through the video stage on at least one chapter, then group them here."
            />
          ) : (
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {chapters.map((c) => (
                <div key={c.id} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/50">
                  <Checkbox
                    id={`range-ch-${c.id}`}
                    checked={selected.has(c.id)}
                    disabled={!c.videoUrl}
                    onCheckedChange={(checked) => toggle(c.id, checked as boolean)}
                  />
                  <Label
                    htmlFor={`range-ch-${c.id}`}
                    className={`flex-1 cursor-pointer text-sm ${!c.videoUrl ? 'text-muted-foreground' : ''}`}
                  >
                    Chapter {c.chapterNumber}
                  </Label>
                  {!c.videoUrl && (
                    <span className="text-xs text-muted-foreground">no video yet</span>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <Input
              placeholder={suggestedLabel || 'Label'}
              value={labelTouched ? label : suggestedLabel}
              onChange={(e) => {
                setLabel(e.target.value)
                setLabelTouched(true)
              }}
              className="max-w-xs"
            />
            <Button size="sm" onClick={createRange} disabled={selected.size === 0 || creating}>
              {creating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Create range ({selected.size} selected)
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="divide-y p-0">
          {loading ? (
            <p className="px-6 py-4 text-sm text-muted-foreground">Loading…</p>
          ) : ranges.length === 0 ? (
            <p className="px-6 py-6 text-center text-sm text-muted-foreground">
              No ranges yet — create one above.
            </p>
          ) : (
            ranges.map((r) => (
              <div key={r.id} className="flex flex-col gap-3 px-6 py-4">
                <div className="flex items-center gap-3">
                  <Film className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{r.label || `Range #${r.id}`}</p>
                    <p className="text-xs text-muted-foreground">
                      {r.chapterNumbers.length} chapter{r.chapterNumbers.length === 1 ? '' : 's'} — {r.chapterNumbers.join(', ')}
                    </p>
                  </div>
                  <Badge variant={statusVariant(r.status)}>{r.status}</Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => renderRange(r.id)}
                    disabled={renderingId === r.id}
                  >
                    {renderingId === r.id ? (
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="mr-1 h-3 w-3" />
                    )}
                    {r.status === 'complete' ? 'Re-render' : 'Render'}
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="ghost" size="icon">
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete this range?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This removes the grouping and its rendered video. The source chapters and their
                          individual videos are untouched.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={() => deleteRange(r.id)}>Delete</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>

                <div className="space-y-2 rounded-md border p-3">
                  <div className="flex items-center gap-3">
                    <Label className="shrink-0 text-xs uppercase tracking-wide text-muted-foreground">
                      Thumbnail text
                    </Label>
                    <Input
                      value={thumbLabelValue(r)}
                      onChange={(e) => setThumbLabelDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                      placeholder="CHAPTERS 7-12"
                      className="max-w-55"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => generateThumbnail(r)}
                      disabled={generatingThumbId === r.id}
                    >
                      {generatingThumbId === r.id ? (
                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                      ) : (
                        <ImagePlus className="mr-1 h-3 w-3" />
                      )}
                      {generatingThumbId === r.id
                        ? 'Generating…'
                        : r.thumbnailUrl
                          ? 'Regenerate'
                          : 'Generate'}
                    </Button>
                    {r.thumbnailUrl && (
                      <div className="ml-auto flex items-center gap-2">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={r.thumbnailUrl} alt="" className="h-14 rounded-md border object-cover" />
                        <Button variant="ghost" size="icon" onClick={() => downloadThumbnail(r)} title="Save thumbnail">
                          <Download className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    A new image for these chapters alone — their narration picks the hook, their panels
                    are the art reference, and this text is drawn into the image in bold. Takes ~30s.
                  </p>
                </div>

                {hasEndCredits ? (
                  <div className="space-y-2 rounded-md border p-3">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                        End-credits outro
                      </Label>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => generateOutro(r.id)}
                        disabled={generatingOutroId === r.id}
                      >
                        {generatingOutroId === r.id ? (
                          <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="mr-1 h-3 w-3" />
                        )}
                        {r.outroText ? 'Regenerate' : 'Generate'}
                      </Button>
                    </div>
                    <Textarea
                      value={outroValue(r)}
                      onChange={(e) => setOutroDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                      placeholder="Generate a line, or write your own — spoken over the end-credits background after Render."
                      rows={3}
                      className="text-sm"
                    />
                    {outroDirty(r) && (
                      <Button size="sm" onClick={() => saveOutro(r.id)} disabled={savingOutroId === r.id}>
                        {savingOutroId === r.id && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                        Save outro
                      </Button>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Upload an end-credits background in Series settings to add an outro to this range.
                  </p>
                )}

                {r.videoUrl && (
                  // eslint-disable-next-line jsx-a11y/media-has-caption
                  <video src={r.videoUrl} controls className="w-full rounded-md" />
                )}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  )
}
