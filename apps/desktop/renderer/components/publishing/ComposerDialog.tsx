import { useEffect, useState } from 'react'
import { Loader2, MessageSquare, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Source = RouterOutputs['publish']['sources'][number]
type Playlist = RouterOutputs['publish']['overview']['playlists'][number]
type Job = RouterOutputs['publish']['jobs'][number]

interface DraftFields {
  title: string
  description: string
  tagsText: string
  visibility: 'private' | 'unlisted' | 'public'
  scheduledAt: string
  madeForKids: boolean
  syntheticContent: boolean
  categoryId: string
  playlistIds: string[]
  uploadCaptions: boolean
}

const EMPTY_FIELDS: DraftFields = {
  title: '',
  description: '',
  tagsText: '',
  visibility: 'private',
  scheduledAt: '',
  madeForKids: false,
  syntheticContent: false,
  categoryId: '24',
  playlistIds: [],
  uploadCaptions: false,
}

function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fromSource(source: Source): DraftFields {
  return {
    title: source.title,
    description: source.description,
    tagsText: source.tags.join(', '),
    visibility: source.visibility,
    scheduledAt: '',
    madeForKids: source.madeForKids,
    syntheticContent: source.syntheticContent ?? false,
    categoryId: source.categoryId,
    playlistIds: source.playlistIds,
    uploadCaptions: source.kind === 'chapter' || source.kind === 'range',
  }
}

/**
 * Create a draft/upload or edit a draft/failed job. Sources prefill from the
 * series' publish defaults; every field stays editable per upload.
 */
export function ComposerDialog({
  open,
  onOpenChange,
  connectionId,
  sources,
  playlists,
  job,
  initialSourceKey,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  connectionId: number
  sources: Source[]
  playlists: Playlist[]
  job: Job | null
  initialSourceKey?: string | null
  onSaved: (queued: boolean) => void | Promise<void>
}) {
  const [sourceKey, setSourceKey] = useState('')
  const [fields, setFields] = useState<DraftFields>(EMPTY_FIELDS)
  const [saveDefault, setSaveDefault] = useState(false)
  const [busy, setBusy] = useState<'draft' | 'queue' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [autofilling, setAutofilling] = useState(false)
  const [showMessage, setShowMessage] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!open) return
    setError(null)
    setBusy(null)
    setSaveDefault(false)
    setAutofilling(false)
    setShowMessage(false)
    setMessage('')
    if (job) {
      setSourceKey(`${job.sourceKind}:${job.sourceId}`)
      setFields({
        title: job.title,
        description: job.description,
        tagsText: job.tags.join(', '),
        visibility: job.visibility,
        scheduledAt: toLocalInput(job.scheduledAt),
        madeForKids: job.madeForKids,
        syntheticContent: job.syntheticContent ?? false,
        categoryId: job.categoryId ?? '24',
        playlistIds: job.playlistIds,
        uploadCaptions: job.uploadCaptions,
      })
      return
    }
    const preferred = initialSourceKey ? sources.find((s) => s.key === initialSourceKey) : undefined
    const source = preferred ?? sources[0]
    setSourceKey(source?.key ?? '')
    setFields(source ? fromSource(source) : EMPTY_FIELDS)
  }, [open, job, initialSourceKey, sources])

  const source = sources.find((s) => s.key === sourceKey)

  const pickSource = (key: string) => {
    setSourceKey(key)
    const next = sources.find((s) => s.key === key)
    if (next) setFields(fromSource(next))
  }

  const togglePlaylist = (id: string, checked: boolean) => {
    setFields((f) => ({
      ...f,
      playlistIds: checked ? [...new Set([...f.playlistIds, id])] : f.playlistIds.filter((p) => p !== id),
    }))
  }

  const metadata = () => ({
    title: fields.title.trim(),
    description: fields.description,
    tags: fields.tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean),
    visibility: fields.visibility,
    scheduledAt: fields.scheduledAt ? new Date(fields.scheduledAt).toISOString() : null,
    madeForKids: fields.madeForKids,
    syntheticContent: fields.syntheticContent,
    categoryId: fields.categoryId.trim() || null,
    playlistIds: fields.playlistIds,
    uploadCaptions: fields.uploadCaptions,
  })

  const autofill = async () => {
    if (!source && !job) return
    setAutofilling(true)
    setError(null)
    try {
      const result = await getTrpc().publish.generateMetadata.mutate({
        connectionId,
        sourceKind: job ? job.sourceKind : source!.kind,
        sourceId: job ? job.sourceId : source!.sourceId,
        current: metadata(),
        userMessage: message.trim() || undefined,
        jobId: job?.id,
      })
      setFields((f) => ({
        ...f,
        title: result.title,
        description: result.description,
        tagsText: result.tags.join(', '),
      }))
      setShowMessage(false)
      toast.success('Metadata filled — review before saving')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setAutofilling(false)
    }
  }

  const submit = async (queue: boolean) => {
    if (!source && !job) return
    setBusy(queue ? 'queue' : 'draft')
    setError(null)
    try {
      if (job) {
        await getTrpc().publish.updateJob.mutate({ id: job.id, metadata: metadata(), saveAsDefault: saveDefault })
        if (queue) await getTrpc().publish.enqueueJob.mutate({ id: job.id })
      } else {
        await getTrpc().publish.createJob.mutate({
          connectionId,
          sourceKind: source!.kind,
          sourceId: source!.sourceId,
          metadata: metadata(),
          queue,
          saveAsDefault: saveDefault,
        })
      }
      toast.success(queue ? 'Upload queued' : 'Draft saved')
      onOpenChange(false)
      await onSaved(queue)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const loadingSources = sources.length === 0 && !job

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{job ? 'Edit upload' : 'New upload'}</DialogTitle>
          <DialogDescription>
            {job
              ? job.remoteId
                ? 'The video is already on YouTube; retrying only finishes the remaining playlist steps. Edit metadata on the Videos tab.'
                : 'Update the metadata, then save or queue the upload.'
              : 'Pick a rendered video; defaults prefill from the series.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-[13px]">
          {!job && (
            <div>
              <label className="mb-1 block text-xs font-medium text-primary">Video</label>
              {loadingSources ? (
                <p className="text-xs text-muted-foreground">Loading rendered videos…</p>
              ) : (
                <Select value={sourceKey} onValueChange={pickSource}>
                  <SelectTrigger className="h-8 w-full text-xs">
                    <SelectValue placeholder="Pick a rendered video" />
                  </SelectTrigger>
                  <SelectContent>
                    {sources.map((s) => (
                      <SelectItem key={s.key} value={s.key}>
                        {s.seriesTitle} · {s.label}
                        {s.uploaded ? ' (already uploaded)' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          )}

          {source && !job && (
            <div className="flex items-center justify-between gap-3 rounded-xl border bg-fill/40 px-3 py-2 text-xs">
              <div className="min-w-0">
                <p className="truncate font-medium text-primary">{source.label}</p>
                <p className="truncate text-muted-foreground">{source.seriesTitle}</p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {source.uploaded && <Badge variant="warning">already uploaded</Badge>}
                <Badge variant="secondary">{source.kind}</Badge>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={autofilling || busy !== null || loadingSources || (!source && !job)}
                onClick={() => void autofill()}
              >
                {autofilling ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-3.5" />}
                {autofilling ? 'Writing…' : 'Autofill with AI'}
              </Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => setShowMessage((v) => !v)}>
                <MessageSquare className="size-3.5" /> {showMessage ? 'Hide message' : 'Ask for changes…'}
              </Button>
              {message.trim() && !showMessage && (
                <span className="truncate text-[11px] text-muted-foreground">message: {message.trim()}</span>
              )}
            </div>
            {showMessage && (
              <div className="space-y-1">
                <Input
                  value={message}
                  maxLength={600}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="e.g. focus on the betrayal, shorter title, mention the cliffhanger"
                />
                <p className="text-[11px] text-muted-foreground">
                  Optional — the AI follows this instead of the series&apos; usual style. Then click Autofill with AI.
                </p>
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
            <div>
              <label className="mb-1 block text-xs font-medium text-primary" htmlFor="upload-title">
                Title
              </label>
              <Input
                id="upload-title"
                value={fields.title}
                maxLength={100}
                onChange={(e) => setFields((f) => ({ ...f, title: e.target.value }))}
              />
              <p className="mt-1 text-[11px] text-muted-foreground">{fields.title.length}/100</p>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-primary">Visibility</label>
              <Select
                value={fields.visibility}
                onValueChange={(v) => setFields((f) => ({ ...f, visibility: v as DraftFields['visibility'] }))}
              >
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
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-primary" htmlFor="upload-description">
              Description
            </label>
            <Textarea
              id="upload-description"
              rows={5}
              value={fields.description}
              onChange={(e) => setFields((f) => ({ ...f, description: e.target.value }))}
            />
            <p className="mt-1 text-[11px] text-muted-foreground">{fields.description.length}/5000</p>
            {(source?.kind === 'range' || job?.sourceKind === 'range') && (
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Chapter timestamps in the description are generated from the measured chapter video lengths.
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-primary" htmlFor="upload-tags">
                Tags (comma separated)
              </label>
              <Input id="upload-tags" value={fields.tagsText} onChange={(e) => setFields((f) => ({ ...f, tagsText: e.target.value }))} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-primary" htmlFor="upload-schedule">
                Schedule (optional)
              </label>
              <Input
                id="upload-schedule"
                type="datetime-local"
                value={fields.scheduledAt}
                onChange={(e) => setFields((f) => ({ ...f, scheduledAt: e.target.value }))}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={fields.madeForKids} onCheckedChange={(v) => setFields((f) => ({ ...f, madeForKids: v === true }))} />
              Made for kids
            </label>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={fields.syntheticContent}
                onCheckedChange={(v) => setFields((f) => ({ ...f, syntheticContent: v === true }))}
              />
              Altered or synthetic content
            </label>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={saveDefault} onCheckedChange={(v) => setSaveDefault(v === true)} />
              Save tags, visibility &amp; playlists as series default
            </label>
          </div>

          {(source?.kind === 'chapter' || source?.kind === 'range' || job?.sourceKind === 'chapter' || job?.sourceKind === 'range') && (
            <label className="flex items-center gap-2 rounded-xl border bg-fill/30 px-3 py-2 text-xs">
              <Checkbox checked={fields.uploadCaptions} onCheckedChange={(v) => setFields((f) => ({ ...f, uploadCaptions: v === true }))} />
              Upload subtitle track (SRT) — timed from the rendered video lengths
            </label>
          )}

          <div>
            <p className="mb-1 flex items-center gap-2 text-xs font-medium text-primary">
              Playlists
              {fields.playlistIds.length > 0 && (
                <span className="font-normal text-muted-foreground">{fields.playlistIds.length} selected</span>
              )}
            </p>
            {playlists.length === 0 ? (
              <p className="text-xs text-muted-foreground">No playlists in the cache yet — refresh the page after connecting.</p>
            ) : (
              <div className="grid max-h-40 gap-1.5 overflow-y-auto rounded-xl border bg-fill/30 p-2.5 sm:grid-cols-2">
                {playlists.map((p) => (
                  <label key={p.id} className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-xs hover:bg-fill">
                    <Checkbox checked={fields.playlistIds.includes(p.id)} onCheckedChange={(v) => togglePlaylist(p.id, v === true)} />
                    <span className="truncate" title={p.title}>
                      {p.title || p.id}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          {error && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>

        <DialogFooter className="border-t pt-3">
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy !== null || autofilling || loadingSources || (!source && !job)}
            onClick={() => void submit(false)}
          >
            {busy === 'draft' ? <Loader2 className="size-4 animate-spin" /> : null} Save draft
          </Button>
          <Button
            size="sm"
            disabled={busy !== null || autofilling || loadingSources || (!source && !job)}
            onClick={() => void submit(true)}
          >
            {busy === 'queue' ? <Loader2 className="size-4 animate-spin" /> : null} Queue upload
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
