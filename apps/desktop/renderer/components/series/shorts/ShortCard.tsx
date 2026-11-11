import { BookOpen, Clock3, FolderOpen, Loader2, Music2, Play, RefreshCw, TriangleAlert, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import { usePending } from '@/hooks/usePending'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Short = RouterOutputs['shorts']['list'][number]

/** "53–55" for a run, "1, 5, 9" otherwise (trimmed when long). */
export function chapterSpan(nums: number[]): string {
  if (nums.length === 0) return 'Chapters not chosen'
  const sorted = [...nums].sort((a, b) => a - b)
  const contiguous = sorted.every((n, i) => i === 0 || n === sorted[i - 1] + 1)
  const body = contiguous
    ? sorted.length === 1
      ? `${sorted[0]}`
      : `${sorted[0]}–${sorted[sorted.length - 1]}`
    : sorted.length > 5
      ? `${sorted.slice(0, 4).join(', ')} … ${sorted[sorted.length - 1]}`
      : sorted.join(', ')
  return `Ch ${body}`
}

function Status({ short }: { short: Short }) {
  if (short.status === 'rendered') return <Badge variant="success">Rendered</Badge>
  if (short.status === 'rendering')
    return (
      <Badge variant="brand">
        <span className="size-1.5 animate-pulse rounded-full bg-brand" aria-hidden="true" />
        Rendering
      </Badge>
    )
  if (short.status === 'failed')
    return (
      <Badge variant="destructive" title={short.error ?? 'The render failed'}>
        Failed
      </Badge>
    )
  return <Badge variant="secondary">Draft</Badge>
}

/** One short: poster (the first shot), status, play, and the render / files / delete actions. */
export function ShortCard({
  short,
  playing,
  onPlay,
  onChanged,
}: {
  short: Short
  /** This card's video is the one playing; the grid allows only one at a time. */
  playing: boolean
  onPlay: () => void
  onChanged: () => void | Promise<void>
}) {
  const rendering = usePending<number>()
  const busy = rendering.isPending(short.id) || short.status === 'rendering'
  const title = short.title || `Short #${short.id}`

  const render = async () => {
    try {
      // The row only reads 'rendering' once main starts; refetch right away so the card shows it.
      await rendering.track(short.id, async () => {
        const run = getTrpc().shorts.render.mutate({ id: short.id })
        void onChanged()
        await run
      })
      await onChanged()
      toast.success('Short rendered')
    } catch (err) {
      reportError('Failed to render short', err)
      await onChanged()
    }
  }

  const reveal = async () => {
    if (!short.videoAssetId) return
    try {
      await getTrpc().files.reveal.mutate(short.videoAssetId)
    } catch (err) {
      reportError('Failed to open the folder', err)
    }
  }

  const remove = async () => {
    try {
      await getTrpc().shorts.delete.mutate({ id: short.id })
      await onChanged()
      toast.success('Short deleted')
    } catch (err) {
      reportError('Failed to delete short', err)
    }
  }

  const rendered = short.status === 'rendered' && short.videoUrl

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border bg-card">
      {/* The video mounts only on Play: a grid of <video> elements each fetching its file is what made the Videos tab heavy. */}
      <div className="relative aspect-9/16 max-h-[560px] shrink-0 overflow-hidden bg-black">
        {playing && short.videoUrl ? (
          <video src={short.videoUrl} controls autoPlay className="size-full object-contain" />
        ) : (
          <>
            {short.posterUrl ? (
              <img src={short.posterUrl} alt="" className="size-full object-cover" />
            ) : (
              <div className="screentone size-full" />
            )}
            <div className="absolute left-2.5 top-2.5 rounded-full bg-card/90 backdrop-blur">
              <Status short={short} />
            </div>
            {rendered && (
              <button
                type="button"
                onClick={onPlay}
                aria-label={`Play ${title}`}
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

      <div className="flex flex-1 flex-col gap-2 p-3">
        <p className="title-serif line-clamp-2 min-h-10 text-[16px] leading-tight">{title}</p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-muted-foreground">
          {short.sentences > 0 && (
            <span className="inline-flex items-center gap-1">
              <Clock3 className="size-3.5" />
              {short.durationSeconds !== null ? Math.round(short.durationSeconds) : `~${Math.round(short.estimatedSeconds)}`} s
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <BookOpen className="size-3.5" />
            {chapterSpan(short.chapters)}
          </span>
          {short.musicName && (
            <span className="inline-flex min-w-0 items-center gap-1">
              <Music2 className="size-3.5 shrink-0" />
              <span className="truncate">{short.musicName}</span>
            </span>
          )}
        </p>
        {short.status === 'failed' && short.error && (
          <p className="line-clamp-2 text-[12px] text-destructive" title={short.error}>
            {short.error}
          </p>
        )}

        <div className="mt-auto flex items-center gap-1 pt-1">
          {short.sentences === 0 ? (
            <span className="px-2 text-[12px] text-muted-foreground">Not written yet</span>
          ) : short.problemCount > 0 ? (
            <span className="inline-flex items-center gap-1 px-2 text-[12px] text-warning">
              <TriangleAlert className="size-3.5" />
              {short.problemCount} problem{short.problemCount === 1 ? '' : 's'}
            </span>
          ) : (
            <Button size="sm" variant={short.status === 'rendered' ? 'secondary' : 'default'} onClick={render} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              {short.status === 'rendered' ? 'Re-render' : 'Render'}
            </Button>
          )}
          {short.videoAssetId && (
            <Button size="sm" variant="ghost" onClick={reveal}>
              <FolderOpen /> Files
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="ml-auto size-7 text-muted-foreground hover:text-destructive"
                aria-label={`Delete ${title}`}
                disabled={busy}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete {title}?</AlertDialogTitle>
                <AlertDialogDescription>
                  This removes the script and both exported videos. The chapters are untouched.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={remove}>Delete</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
    </div>
  )
}
