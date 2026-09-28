import { useState } from 'react'
import { Captions, Download, ImagePlus, Loader2, Play, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/empty-state'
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
import { cn } from '@/lib/utils'
import { usePending } from '@/hooks/usePending'
import { useThumbnailProgress } from '@/hooks/useThumbnailProgress'
import { ThumbnailProgress, ThumbnailRunBadge } from '@/components/ThumbnailProgress'
import { thumbnailProgressKey } from '~/features/thumbnail/steps'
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
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [label, setLabel] = useState('')
  const [labelTouched, setLabelTouched] = useState(false)
  const [creating, setCreating] = useState(false)
  const rendering = usePending<number>()
  const [outroDrafts, setOutroDrafts] = useState<Record<number, string>>({})
  const generatingOutro = usePending<number>()
  const savingOutro = usePending<number>()
  const [thumbLabelDrafts, setThumbLabelDrafts] = useState<Record<number, string>>({})
  const [thumbPromptDrafts, setThumbPromptDrafts] = useState<Record<number, string>>({})
  const generatingThumb = usePending<number>()
  const thumbProgress = useThumbnailProgress()
  const [playing, setPlaying] = useState<number | null>(null)
  const [openPanel, setOpenPanel] = useState<Record<number, 'thumb' | 'outro' | null>>({})

  const outroValue = (r: ChapterRange) => outroDrafts[r.id] ?? r.outroText ?? ''
  const outroDirty = (r: ChapterRange) => outroValue(r) !== (r.outroText ?? '')

  // The range's own label ("Chapters 7-12") is the default now that this text
  // is drawn INTO the image rather than stamped on as a "PT 2" corner badge —
  // matches the server's fallback chain in chapterRanges.generateThumbnail.
  const thumbLabelValue = (r: ChapterRange) =>
    thumbLabelDrafts[r.id] ?? r.label ?? r.partLabel ?? ''
  const thumbPromptValue = (r: ChapterRange) => thumbPromptDrafts[r.id] ?? r.thumbnailPrompt

  const generateThumbnail = async (r: ChapterRange) => {
    try {
      const updated = await generatingThumb.track(r.id, () =>
        thumbProgress.track(thumbnailProgressKey.range(r.id), () =>
          getTrpc().chapterRanges.generateThumbnail.mutate({
            id: r.id,
            label: thumbLabelValue(r).trim(),
            userPrompt: thumbPromptValue(r),
          }),
        ),
      )
      setThumbLabelDrafts((prev) => ({ ...prev, [r.id]: updated.partLabel ?? '' }))
      setThumbPromptDrafts((prev) => ({ ...prev, [r.id]: updated.thumbnailPrompt }))
      await onChanged()
      toast.success('Thumbnail generated for this range')
    } catch (err) {
      toast.error('Failed to generate thumbnail', { description: String(err) })
    }
  }

  const savingSrt = usePending<number>()
  const downloadSrt = async (r: ChapterRange) => {
    try {
      const result = await savingSrt.track(r.id, () => getTrpc().chapterRanges.saveSrt.mutate(r.id))
      if (result.saved) toast.success('Subtitles saved', { description: `${result.cues} captions · ${result.path}` })
    } catch (err) {
      toast.error('Failed to save subtitles', { description: String(err) })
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
    try {
      const updated = await generatingOutro.track(id, () => getTrpc().chapterRanges.generateOutro.mutate(id))
      setOutroDrafts((prev) => ({ ...prev, [id]: updated.outroText ?? '' }))
      toast.success('Outro generated — review before rendering')
    } catch (err) {
      toast.error('Failed to generate outro', { description: String(err) })
    }
  }

  const saveOutro = async (id: number) => {
    try {
      await savingOutro.track(id, () => getTrpc().chapterRanges.update.mutate({ id, outroText: outroDrafts[id] ?? '' }))
      await onChanged()
      toast.success('Outro saved')
    } catch (err) {
      toast.error('Failed to save outro', { description: String(err) })
    }
  }

  const readyChapters = chapters.filter((c) => c.videoUrl)

  // A range is picked by its ends, not 121 checkboxes; what's inside is shown
  // back before anything is created, including which chapters can't join yet.
  const lo = Number(from)
  const hi = Number(to)
  const bounded = from !== '' && to !== '' && lo <= hi
  const inRange = bounded
    ? chapters.filter((c) => c.chapterNumber >= lo && c.chapterNumber <= hi).sort((a, b) => a.chapterNumber - b.chapterNumber)
    : []
  const missing = inRange.filter((c) => !c.videoUrl).map((c) => c.chapterNumber)
  const canCreate = inRange.length > 0 && missing.length === 0
  const suggestedLabel = !bounded ? '' : lo === hi ? `Chapter ${lo}` : `Chapters ${lo}-${hi}`

  const preview = !bounded
    ? from !== '' && to !== '' ? 'The first chapter must come before the last.' : 'Pick the first and last chapter.'
    : inRange.length === 0
      ? 'No chapters in that range.'
      : missing.length > 0
        ? `${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ` and ${missing.length - 6} more` : ''} ${missing.length === 1 ? 'has' : 'have'} no video yet.`
        : `${inRange.length} chapter video${inRange.length === 1 ? '' : 's'} ready to join.`

  const createRange = async () => {
    if (!canCreate) return
    setCreating(true)
    try {
      await getTrpc().chapterRanges.create.mutate({
        seriesSlug,
        chapterIds: inRange.map((c) => c.id),
        label: labelTouched ? label.trim() : undefined,
      })
      setFrom('')
      setTo('')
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
    try {
      await rendering.track(id, () => getTrpc().chapterRanges.render.mutate(id))
      await onChanged()
      toast.success('Range video rendered')
    } catch (err) {
      toast.error('Failed to render range', { description: String(err) })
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

  // Newest first: a range just created lands next to the form that made it.
  const ordered = [...ranges].sort((a, b) => b.id - a.id)

  return (
    <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
      {/* The first tile is the way to make another one. */}
      <div className="flex flex-col rounded-xl border border-dashed bg-card p-4">
        <p className="title-serif text-[16px]">New video</p>
        <p className="mt-0.5 text-[12px] text-muted-foreground">Join rendered chapters into one upload.</p>
        {readyChapters.length === 0 ? (
          <p className="mt-auto pt-6 text-[12px] text-muted-foreground">
            No chapter has a rendered video yet. Run one through the video stage first.
          </p>
        ) : (
          <div className="mt-4 flex flex-1 flex-col gap-3">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="range-from">From chapter</Label>
                <Input
                  id="range-from"
                  type="number"
                  min={1}
                  placeholder={String(readyChapters[0].chapterNumber)}
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="range-to">To chapter</Label>
                <Input
                  id="range-to"
                  type="number"
                  min={1}
                  placeholder={String(readyChapters[readyChapters.length - 1].chapterNumber)}
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="range-label">Title</Label>
              <Input
                id="range-label"
                placeholder={suggestedLabel || 'Chapters 7-12'}
                value={labelTouched ? label : suggestedLabel}
                onChange={(e) => {
                  setLabel(e.target.value)
                  setLabelTouched(true)
                }}
              />
            </div>
            <p className={`text-[12px] ${missing.length > 0 ? 'text-warning' : 'text-muted-foreground'}`}>{preview}</p>
            <Button className="mt-auto" onClick={createRange} disabled={!canCreate || creating}>
              {creating ? <Loader2 className="animate-spin" /> : <Plus />}
              Create video
            </Button>
          </div>
        )}
      </div>

      {loading
        ? [0, 1].map((i) => <Skeleton key={i} className="aspect-4/3 rounded-xl" />)
        : ordered.map((r) => {
            const panel = openPanel[r.id] ?? null
            const thumbRun = thumbProgress.run(thumbnailProgressKey.range(r.id))
            const makingThumb = generatingThumb.isPending(r.id)
            const toggle = (p: 'thumb' | 'outro') => setOpenPanel((prev) => ({ ...prev, [r.id]: prev[r.id] === p ? null : p }))
            return (
              <div key={r.id} className="flex flex-col overflow-hidden rounded-xl border bg-card">
                {/* Nothing is loaded until asked for: a grid of <video> elements
                    each fetching its file is what made this page heavy. */}
                <div className="relative aspect-video bg-black">
                  {playing === r.id && r.videoUrl ? (
                    <video src={r.videoUrl} controls autoPlay className="size-full" />
                  ) : (
                    <>
                      {r.thumbnailUrl ? (
                        <img
                          src={r.thumbnailUrl}
                          alt=""
                          className={cn('size-full object-cover transition-opacity duration-500', makingThumb && 'opacity-50')}
                        />
                      ) : (
                        <div className={cn('screentone flex size-full items-center justify-center', makingThumb && 'animate-pulse')}>
                          <span className="title-serif px-6 text-center text-[22px] text-muted-foreground">
                            {r.label || `Range #${r.id}`}
                          </span>
                        </div>
                      )}
                      <Badge variant={statusVariant(r.status)} className="absolute left-2.5 top-2.5 bg-card/90 backdrop-blur">
                        {statusLabel(r.status)}
                      </Badge>
                      {makingThumb && thumbRun && (
                        <div className="absolute inset-x-2.5 bottom-2.5 z-10 flex">
                          <ThumbnailRunBadge run={thumbRun} />
                        </div>
                      )}
                      {r.videoUrl && (
                        <button
                          type="button"
                          onClick={() => setPlaying(r.id)}
                          aria-label={`Play ${r.label || 'video'}`}
                          className="group absolute inset-0 flex items-center justify-center outline-none"
                        >
                          <span className="grid size-12 place-items-center rounded-full bg-black/55 text-white backdrop-blur transition-transform group-hover:scale-110 group-focus-visible:ring-2 group-focus-visible:ring-ring">
                            <Play className="ml-0.5 size-5 fill-current" />
                          </span>
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className="flex flex-1 flex-col gap-2.5 p-3">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="title-serif truncate text-[16px]">{r.label || `Range #${r.id}`}</p>
                      <p className="text-[12px] text-muted-foreground">
                        {/* The count alone when the title already names the span. */}
                        {r.label ? '' : `${chapterSpan(r.chapterNumbers)} · `}
                        {r.chapterNumbers.length} chapter{r.chapterNumbers.length === 1 ? '' : 's'}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant={r.status === 'complete' ? 'secondary' : 'default'}
                      onClick={() => renderRange(r.id)}
                      disabled={rendering.isPending(r.id) || r.status === 'rendering'}
                    >
                      {rendering.isPending(r.id) || r.status === 'rendering' ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                      {r.status === 'complete' ? 'Re-render' : 'Render'}
                    </Button>
                  </div>

                  <div className="flex items-center gap-1">
                    <Button size="sm" variant={panel === 'thumb' ? 'secondary' : 'ghost'} onClick={() => toggle('thumb')}>
                      <ImagePlus /> Thumbnail
                    </Button>
                    <Button size="sm" variant={panel === 'outro' ? 'secondary' : 'ghost'} onClick={() => toggle('outro')}>
                      <Sparkles /> Outro
                    </Button>
                    {r.videoUrl && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => downloadSrt(r)}
                        disabled={savingSrt.isPending(r.id)}
                        title="Download subtitles (.srt) to upload to YouTube"
                      >
                        {savingSrt.isPending(r.id) ? <Loader2 className="animate-spin" /> : <Captions />} SRT
                      </Button>
                    )}
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="ml-auto size-7 text-muted-foreground hover:text-destructive"
                          aria-label={`Delete ${r.label || 'range'}`}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete {r.label || 'this video'}?</AlertDialogTitle>
                          <AlertDialogDescription>
                            This removes the video and its thumbnail. The chapters and their own videos are untouched.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={() => deleteRange(r.id)}>Delete</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>

                  {panel === 'thumb' && (
                    <div className="space-y-2 border-t pt-2.5">
                      <Label htmlFor={`thumb-${r.id}`}>Text on the thumbnail</Label>
                      <div className="flex gap-1.5">
                        <Input
                          id={`thumb-${r.id}`}
                          value={thumbLabelValue(r)}
                          onChange={(e) => setThumbLabelDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                          placeholder="CHAPTERS 7-12"
                        />
                        <Button
                          variant="secondary"
                          onClick={() => generateThumbnail(r)}
                          disabled={generatingThumb.isPending(r.id)}
                        >
                          {generatingThumb.isPending(r.id) && <Loader2 className="animate-spin" />}
                          {generatingThumb.isPending(r.id) ? 'Generating' : r.thumbnailUrl ? 'Regenerate' : 'Generate'}
                        </Button>
                        {r.thumbnailUrl && (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => downloadThumbnail(r)}
                            title="Save thumbnail"
                            aria-label="Save thumbnail"
                          >
                            <Download className="size-4" />
                          </Button>
                        )}
                      </div>
                      <Label htmlFor={`thumb-prompt-${r.id}`}>Your direction (optional)</Label>
                      <Textarea
                        id={`thumb-prompt-${r.id}`}
                        value={thumbPromptValue(r)}
                        onChange={(e) => setThumbPromptDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                        placeholder="e.g. use the betrayal in chapter 40; night, rain, her alone in frame"
                        maxLength={1000}
                        rows={2}
                        disabled={makingThumb}
                      />
                      {thumbRun && <ThumbnailProgress run={thumbRun} />}
                    </div>
                  )}

                  {panel === 'outro' && (
                    <div className="space-y-2 border-t pt-2.5">
                      {hasEndCredits ? (
                        <>
                          <textarea
                            value={outroValue(r)}
                            onChange={(e) => setOutroDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))}
                            placeholder="The line spoken over the end credits"
                            rows={3}
                            className="caption-box field-sizing-content resize-none"
                          />
                          <div className="flex gap-1.5">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => generateOutro(r.id)}
                              disabled={generatingOutro.isPending(r.id)}
                            >
                              {generatingOutro.isPending(r.id) ? <Loader2 className="animate-spin" /> : <Sparkles />}
                              {r.outroText ? 'Write another' : 'Write one'}
                            </Button>
                            {outroDirty(r) && (
                              <Button size="sm" onClick={() => saveOutro(r.id)} disabled={savingOutro.isPending(r.id)}>
                                {savingOutro.isPending(r.id) && <Loader2 className="animate-spin" />}
                                Save
                              </Button>
                            )}
                          </div>
                        </>
                      ) : (
                        <p className="text-[12px] text-muted-foreground">
                          Add an end-credits background in this series&apos; Settings to give videos an outro.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
    </div>
  )
}

/** "7–12" for a run, the list otherwise (trimmed when long). */
function chapterSpan(nums: number[]): string {
  if (nums.length === 0) return 'No chapters'
  const sorted = [...nums].sort((a, b) => a - b)
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1)
  if (contiguous) return sorted.length === 1 ? `Chapter ${sorted[0]}` : `Chapters ${sorted[0]}–${sorted[sorted.length - 1]}`
  return `Chapters ${sorted.length > 6 ? `${sorted.slice(0, 5).join(', ')} … ${sorted[sorted.length - 1]}` : sorted.join(', ')}`
}

function statusLabel(status: string): string {
  return { complete: 'Rendered', rendering: 'Rendering', failed: 'Render failed' }[status] ?? 'Not rendered'
}
