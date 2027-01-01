import { useMemo, useState } from 'react'
import { ExternalLink, Loader2, Pencil, Search, Trash2, Video } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { RemoteImage } from '@/components/ui/remote-image'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Video = RouterOutputs['publish']['overview']['videos'][number]

function formatDuration(iso: string | undefined): string | null {
  if (!iso) return null
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso)
  if (!m) return null
  const [h, min, s] = [Number(m[1] ?? 0), Number(m[2] ?? 0), Number(m[3] ?? 0)]
  if (!h && !min && !s) return null
  return h > 0 ? `${h}:${String(min).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${min}:${String(s).padStart(2, '0')}`
}

function formatDate(value: string | undefined): string | null {
  if (!value) return null
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function VideoEditDialog({
  video,
  connectionId,
  open,
  onOpenChange,
  onSaved,
}: {
  video: Video
  connectionId: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => Promise<void>
}) {
  const [title, setTitle] = useState(video.title)
  const [description, setDescription] = useState(video.description)
  const [visibility, setVisibility] = useState<'private' | 'unlisted' | 'public'>(
    video.privacyStatus === 'unlisted' || video.privacyStatus === 'public' ? video.privacyStatus : 'private',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await getTrpc().publish.updateVideoMetadata.mutate({ connectionId, remoteId: video.id, title, description, visibility })
      toast.success('Video updated')
      onOpenChange(false)
      await onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit video</DialogTitle>
          <DialogDescription>Changes are sent to YouTube and the cached list refreshes afterwards.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-[13px]">
          <div>
            <label className="mb-1 block text-xs font-medium text-primary" htmlFor="yt-edit-title">
              Title
            </label>
            <Input id="yt-edit-title" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
            <p className="mt-1 text-[11px] text-muted-foreground">{title.length}/100</p>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-primary" htmlFor="yt-edit-desc">
              Description
            </label>
            <Textarea id="yt-edit-desc" rows={6} value={description} onChange={(e) => setDescription(e.target.value)} />
            <p className="mt-1 text-[11px] text-muted-foreground">{description.length}/5000</p>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-primary">Visibility</label>
            <Select value={visibility} onValueChange={(v) => setVisibility(v as typeof visibility)}>
              <SelectTrigger className="h-8 w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="private">Private</SelectItem>
                <SelectItem value="unlisted">Unlisted</SelectItem>
                <SelectItem value="public">Public</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {error && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void save()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function VideosTab({
  connectionId,
  videos,
  refresh,
}: {
  connectionId: number
  videos: Video[]
  refresh: (force?: boolean) => Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Video | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? videos.filter((v) => v.title.toLowerCase().includes(q)) : videos
  }, [videos, query])

  const remove = async (video: Video) => {
    setDeleting(video.id)
    try {
      await getTrpc().publish.deleteVideo.mutate({ connectionId, remoteId: video.id })
      toast.success('Video deleted from YouTube')
      await refresh(true)
    } catch (err) {
      reportError('Delete video', err)
    } finally {
      setDeleting(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search uploaded videos"
            className="h-8 w-72 pl-8 text-xs"
          />
        </div>
        <span className="text-xs text-muted-foreground">
          {filtered.length === videos.length ? `${videos.length} videos` : `${filtered.length} of ${videos.length} videos`}
        </span>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={Video}
          title={videos.length === 0 ? 'No uploaded videos yet' : 'No videos match'}
          description={
            videos.length === 0
              ? 'Videos on the connected channel appear here after the first sync. Use Refresh if you just uploaded outside the app.'
              : 'Try a different title.'
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((video) => {
            const duration = formatDuration(video.duration)
            const date = formatDate(video.publishedAt)
            return (
              <article
                key={video.id}
                className="group flex flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-brand/35"
              >
                <div className="relative aspect-video w-full overflow-hidden bg-fill">
                  {video.thumbnailUrl ? (
                    <RemoteImage
                      src={video.thumbnailUrl}
                      className="size-full transition-transform duration-300 group-hover:scale-[1.02]"
                      fallback={<div className="screentone size-full" />}
                    />
                  ) : (
                    <div className="screentone size-full" />
                  )}
                  {video.privacyStatus && (
                    <Badge
                      variant={video.privacyStatus === 'public' ? 'success' : 'secondary'}
                      className="absolute top-2 left-2 bg-background/85 backdrop-blur"
                    >
                      {video.privacyStatus}
                    </Badge>
                  )}
                  {duration && (
                    <span className="absolute right-2 bottom-2 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
                      {duration}
                    </span>
                  )}
                </div>

                <div className="flex flex-1 flex-col p-3">
                  <h3 className="line-clamp-2 text-[13px] leading-snug font-semibold text-primary" title={video.title}>
                    {video.title || video.id}
                  </h3>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{video.description || 'No description'}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {video.uploadStatus && video.uploadStatus !== 'processed' && <Badge variant="warning">{video.uploadStatus}</Badge>}
                    {video.processingStatus && video.processingStatus !== 'succeeded' && (
                      <Badge variant="info">{video.processingStatus}</Badge>
                    )}
                    {date && <span className="text-[11px] text-muted-foreground">{date}</span>}
                  </div>

                  <div className="mt-auto flex items-center gap-1 border-t pt-2.5">
                    <Button size="sm" variant="secondary" onClick={() => setEditing(video)}>
                      <Pencil className="size-3.5" /> Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void getTrpc()
                          .publish.openVideo.mutate({ remoteId: video.id })
                          .catch((err) => reportError('Open YouTube video', err))
                      }
                    >
                      <ExternalLink className="size-3.5" /> Open
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="ml-auto size-7"
                          aria-label={`Delete ${video.title}`}
                          title="Delete from YouTube"
                          disabled={deleting === video.id}
                        >
                          {deleting === video.id ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete this video from YouTube?</AlertDialogTitle>
                          <AlertDialogDescription>
                            “{video.title}” will be permanently deleted from the channel. This cannot be undone.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction onClick={() => void remove(video)}>Delete</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {editing && (
        <VideoEditDialog
          key={editing.id}
          video={editing}
          connectionId={connectionId}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          onSaved={() => refresh(true)}
        />
      )}
    </div>
  )
}
