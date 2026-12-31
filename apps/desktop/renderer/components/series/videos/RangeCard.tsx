import { useRef, useState } from 'react'
import {
  Captions,
  Clapperboard,
  Download,
  ImagePlus,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Wand2,
} from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import type { useThumbnailProgress } from '@/hooks/useThumbnailProgress'
import { ThumbnailProgressDialog, ThumbnailRunBadge } from './ThumbnailProgress'
import { EDIT_STEPS, MAX_EDIT_INSTRUCTION, thumbnailProgressKey } from '~/features/thumbnail/steps'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { RangeIntro } from './RangeIntro'
import { PublishRangeDialog } from '@/components/publishing/PublishRangeDialog'

type ChapterRange = RouterOutputs['chapterRanges']['list'][number]

function statusVariant(status: string): 'success' | 'secondary' | 'warning' | 'destructive' {
  if (status === 'complete') return 'success'
  if (status === 'rendering') return 'warning'
  if (status === 'failed') return 'destructive'
  return 'secondary'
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

/** One rendered range: its video, thumbnail, intro and outro tools. Owns its own drafts and in-flight state. */
export function RangeCard({
  r,
  hasEndCredits,
  playing,
  onPlay,
  thumbProgress,
  onChanged,
}: {
  r: ChapterRange
  hasEndCredits: boolean
  /** This card's video is the one playing; the grid allows only one at a time. */
  playing: boolean
  onPlay: () => void
  /** One shared subscription for the whole grid (hooks/useThumbnailProgress). */
  thumbProgress: ReturnType<typeof useThumbnailProgress>
  onChanged: () => void | Promise<void>
}) {
  const [panel, setPanel] = useState<'thumb' | 'intro' | 'outro' | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  // Drafts: undefined until the user types, so the saved value shows through until then.
  const [outroDraft, setOutroDraft] = useState<string>()
  const [outroPromptDraft, setOutroPromptDraft] = useState<string>()
  const [thumbLabelDraft, setThumbLabelDraft] = useState<string>()
  const [thumbPromptDraft, setThumbPromptDraft] = useState<string>()
  const [thumbEditDraft, setThumbEditDraft] = useState('')
  const rendering = usePending<number>()
  const generatingOutro = usePending<number>()
  const savingOutro = usePending<number>()
  const generatingThumb = usePending<number>()
  const editingThumb = usePending<number>()
  const uploadingThumb = usePending<number>()
  const savingSrt = usePending<number>()

  const outroValue = () => outroDraft ?? r.outroText ?? ''
  const outroDirty = () => outroValue() !== (r.outroText ?? '')
  const outroPromptValue = () => outroPromptDraft ?? r.outroPrompt

  // The range's own label ("Chapters 7-12") is the default now that this text
  // is drawn INTO the image rather than stamped on as a "PT 2" corner badge —
  // matches the server's fallback chain in chapterRanges.generateThumbnail.
  const thumbLabelValue = () => thumbLabelDraft ?? r.label ?? r.partLabel ?? ''
  const thumbPromptValue = () => thumbPromptDraft ?? r.thumbnailPrompt

  const generateThumbnail = async () => {
    try {
      const updated = await generatingThumb.track(r.id, () =>
        thumbProgress.track(thumbnailProgressKey.range(r.id), () =>
          getTrpc().chapterRanges.generateThumbnail.mutate({
            id: r.id,
            label: thumbLabelValue().trim(),
            userPrompt: thumbPromptValue(),
          }),
        ),
      )
      setThumbLabelDraft(updated.partLabel ?? '')
      setThumbPromptDraft(updated.thumbnailPrompt)
      await onChanged()
      toast.success('Thumbnail generated for this range')
    } catch (err) {
      reportError('Failed to generate thumbnail', err)
    }
  }

  // The creator's own base image for this range. Then `editThumb` changes it in
  // words — which is the whole point of allowing an upload here.
  const uploadThumbnail = async () => {
    const filePath = await getTrpc().files.pickPath.mutate()
    if (!filePath) return
    try {
      await uploadingThumb.track(r.id, () => getTrpc().chapterRanges.setThumbnail.mutate({ id: r.id, filePath }))
      await onChanged()
      toast.success('Thumbnail uploaded')
    } catch (err) {
      reportError('Failed to upload thumbnail', err)
    }
  }

  const editThumbnail = async () => {
    const instruction = thumbEditDraft.trim()
    if (!instruction) return
    try {
      await editingThumb.track(r.id, () =>
        thumbProgress.track(thumbnailProgressKey.range(r.id), () =>
          getTrpc().chapterRanges.editThumbnail.mutate({ id: r.id, instruction }),
        ),
      )
      setThumbEditDraft('')
      await onChanged()
      toast.success('Thumbnail updated')
    } catch (err) {
      reportError('Failed to edit the thumbnail', err)
    }
  }

  const downloadSrt = async () => {
    try {
      const result = await savingSrt.track(r.id, () => getTrpc().chapterRanges.saveSrt.mutate(r.id))
      if (result.saved)
        toast.success('Subtitles saved', {
          description: `${result.cues} captions${result.estimated ? ` · ${result.estimated} panels estimated` : ''} · ${result.path}`,
        })
    } catch (err) {
      reportError('Failed to save subtitles', err)
    }
  }

  const downloadThumbnail = async () => {
    if (!r.thumbnailAssetId) return
    try {
      const result = await getTrpc().files.saveAs.mutate({
        assetId: r.thumbnailAssetId,
        suggestedName: `${(r.label || 'range').replace(/\s+/g, '-')}-thumbnail`,
      })
      if (result.saved) toast.success('Thumbnail saved')
    } catch (err) {
      reportError('Failed to save thumbnail', err)
    }
  }

  const generateOutro = async () => {
    const id = r.id
    try {
      const updated = await generatingOutro.track(id, () =>
        getTrpc().chapterRanges.generateOutro.mutate({ id, direction: outroPromptValue() }),
      )
      setOutroDraft(updated.outroText ?? '')
      setOutroPromptDraft(updated.outroPrompt)
      toast.success('Outro generated — review before rendering')
    } catch (err) {
      reportError('Failed to generate outro', err)
    }
  }

  const saveOutro = async () => {
    try {
      await savingOutro.track(r.id, () => getTrpc().chapterRanges.update.mutate({ id: r.id, outroText: outroDraft ?? '' }))
      await onChanged()
      toast.success('Outro saved')
    } catch (err) {
      reportError('Failed to save outro', err)
    }
  }

  const stopped = useRef(false)
  const renderRange = async () => {
    stopped.current = false
    try {
      await rendering.track(r.id, () => getTrpc().chapterRanges.render.mutate(r.id))
      toast.success('Range video rendered')
    } catch (err) {
      if (!stopped.current) reportError('Failed to render range', err)
    } finally {
      await onChanged()
    }
  }
  const stopRender = async () => {
    stopped.current = true
    try {
      await getTrpc().chapterRanges.cancelRender.mutate(r.id)
    } catch (err) {
      reportError('Failed to stop the render', err)
    }
  }

  const deleteRange = async () => {
    try {
      await getTrpc().chapterRanges.remove.mutate(r.id)
      await onChanged()
      toast.success('Range deleted')
    } catch (err) {
      reportError('Failed to delete range', err)
    }
  }

  const thumbRun = thumbProgress.run(thumbnailProgressKey.range(r.id))
  const editing = editingThumb.isPending(r.id)
  const makingThumb = generatingThumb.isPending(r.id) || editing
  const toggle = (p: 'thumb' | 'intro' | 'outro') => setPanel((cur) => (cur === p ? null : p))

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border bg-card">
      {/* Nothing is loaded until asked for: a grid of <video> elements
          each fetching its file is what made this page heavy. */}
      <div className="relative aspect-video bg-black">
        {playing && r.videoUrl ? (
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
                <span className="title-serif px-6 text-center text-[22px] text-muted-foreground">{r.label || `Range #${r.id}`}</span>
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
                onClick={onPlay}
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
          {rendering.isPending(r.id) || r.status === 'rendering' ? (
            <Button size="sm" variant="secondary" onClick={stopRender}>
              <Loader2 className="animate-spin" />
              <Square className="fill-current" />
              Stop
            </Button>
          ) : (
            <Button size="sm" variant={r.status === 'complete' ? 'secondary' : 'default'} onClick={renderRange}>
              <RefreshCw />
              {r.status === 'complete' ? 'Re-render' : 'Render'}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant={panel === 'thumb' ? 'secondary' : 'ghost'} onClick={() => toggle('thumb')}>
            <ImagePlus /> Thumbnail
          </Button>
          <Button size="sm" variant={panel === 'intro' ? 'secondary' : 'ghost'} onClick={() => toggle('intro')}>
            <Clapperboard /> Intro
          </Button>
          <Button size="sm" variant={panel === 'outro' ? 'secondary' : 'ghost'} onClick={() => toggle('outro')}>
            <Sparkles /> Outro
          </Button>
          {r.videoUrl && (
            <Button size="sm" variant="ghost" onClick={downloadSrt} disabled={savingSrt.isPending(r.id)} title="Download subtitles (.srt)">
              {savingSrt.isPending(r.id) ? <Loader2 className="animate-spin" /> : <Captions />} SRT
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={!r.videoUrl}
            onClick={() => setUploadOpen(true)}
            title={r.videoUrl ? 'Upload this range to YouTube' : 'Render the range first'}
          >
            <Upload /> Upload
          </Button>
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
                  This removes the video, its thumbnail and its intro. The chapters and their own videos are untouched.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={deleteRange}>Delete</AlertDialogAction>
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
                value={thumbLabelValue()}
                onChange={(e) => setThumbLabelDraft(e.target.value)}
                placeholder="CHAPTERS 7-12"
              />
              <Button variant="secondary" onClick={generateThumbnail} disabled={generatingThumb.isPending(r.id)}>
                {generatingThumb.isPending(r.id) && <Loader2 className="animate-spin" />}
                {generatingThumb.isPending(r.id) ? 'Generating' : r.thumbnailUrl ? 'Regenerate' : 'Generate'}
              </Button>
              {r.thumbnailUrl && (
                <Button variant="ghost" size="icon" onClick={downloadThumbnail} title="Save thumbnail" aria-label="Save thumbnail">
                  <Download className="size-4" />
                </Button>
              )}
            </div>
            <Label htmlFor={`thumb-prompt-${r.id}`}>Your direction (optional)</Label>
            <Textarea
              id={`thumb-prompt-${r.id}`}
              value={thumbPromptValue()}
              onChange={(e) => setThumbPromptDraft(e.target.value)}
              placeholder="e.g. use the betrayal in chapter 40; night, rain, her alone in frame"
              maxLength={1000}
              rows={2}
              disabled={makingThumb}
            />

            {/* Bring your own picture, then change it in words. The
                edit needs a base image, so it only shows once one exists. */}
            <div className="flex items-end gap-1.5">
              <div className="flex-1 space-y-1.5">
                <Label htmlFor={`thumb-edit-${r.id}`}>{r.thumbnailUrl ? 'Change this image' : 'Or start from your own image'}</Label>
                {r.thumbnailUrl ? (
                  <Input
                    id={`thumb-edit-${r.id}`}
                    value={thumbEditDraft}
                    onChange={(e) => setThumbEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void editThumbnail()
                    }}
                    placeholder="e.g. make it night, add rain, remove the text"
                    maxLength={MAX_EDIT_INSTRUCTION}
                    disabled={makingThumb}
                  />
                ) : (
                  <p className="text-[12px] text-muted-foreground">Upload one and you can change it with a prompt.</p>
                )}
              </div>
              {r.thumbnailUrl && (
                <Button variant="secondary" onClick={editThumbnail} disabled={makingThumb || !thumbEditDraft.trim()}>
                  {editing ? <Loader2 className="animate-spin" /> : <Wand2 />}
                  Apply
                </Button>
              )}
              <Button variant="ghost" onClick={uploadThumbnail} disabled={makingThumb || uploadingThumb.isPending(r.id)}>
                {uploadingThumb.isPending(r.id) ? <Loader2 className="animate-spin" /> : <Upload />}
                Upload
              </Button>
            </div>

            <ThumbnailProgressDialog
              run={thumbRun}
              title={`${editing ? 'Editing' : 'Generating'} the thumbnail for ${r.label || 'this range'}`}
              steps={editing ? EDIT_STEPS : undefined}
            />
          </div>
        )}

        {panel === 'intro' && <RangeIntro r={r} onChanged={onChanged} />}

        <PublishRangeDialog open={uploadOpen} onOpenChange={setUploadOpen} rangeId={r.id} />

        {panel === 'outro' && (
          <div className="space-y-2 border-t pt-2.5">
            {hasEndCredits ? (
              <>
                <textarea
                  value={outroValue()}
                  onChange={(e) => setOutroDraft(e.target.value)}
                  placeholder="The line spoken over the end credits"
                  rows={3}
                  className="caption-box field-sizing-content resize-none"
                />
                <Label htmlFor={`outro-prompt-${r.id}`}>Your direction (optional)</Label>
                {/* maxLength is a literal, like the thumbnail direction above:
                    prompts/outro.ts pulls in zod and the narration prompts, so the
                    renderer must not value-import it. The server caps it as well. */}
                <Textarea
                  id={`outro-prompt-${r.id}`}
                  value={outroPromptValue()}
                  onChange={(e) => setOutroPromptDraft(e.target.value)}
                  placeholder="e.g. tease the tournament arc, mention the Discord"
                  maxLength={500}
                  rows={2}
                  disabled={generatingOutro.isPending(r.id)}
                />
                <div className="flex gap-1.5">
                  <Button size="sm" variant="secondary" onClick={generateOutro} disabled={generatingOutro.isPending(r.id)}>
                    {generatingOutro.isPending(r.id) ? <Loader2 className="animate-spin" /> : <Sparkles />}
                    {r.outroText ? 'Write another' : 'Write one'}
                  </Button>
                  {outroDirty() && (
                    <Button size="sm" onClick={saveOutro} disabled={savingOutro.isPending(r.id)}>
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
}
