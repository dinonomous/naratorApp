import { useState } from 'react'
import Link from 'next/link'
import { Loader2, Sparkles, Upload, Wand2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useAssets } from '@/hooks/useAssets'
import { getTrpc } from '@/lib/trpc'
import { cn } from '@/lib/utils'
import { useThumbnailProgress } from '@/hooks/useThumbnailProgress'
import { ThumbnailProgressDialog, ThumbnailRunBadge } from '@/components/ThumbnailProgress'
import { EDIT_STEPS, MAX_EDIT_INSTRUCTION, thumbnailProgressKey } from '~/features/thumbnail/steps'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Series = RouterOutputs['series']['get']

type MediaCardProps = {
  slug: string
  series: Series
  onChanged: () => void | Promise<void>
}

/**
 * The series' cover image. Doubles as the base layer for every chapter
 * range's part-badge thumbnail, which is why the ranges list is dead until
 * one exists.
 */
export function ThumbnailCard({ slug, series, onChanged }: MediaCardProps) {
  const [generating, setGenerating] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [direction, setDirection] = useState(series.thumbnailPrompt)
  const [edit, setEdit] = useState('')
  const [editing, setEditing] = useState(false)
  const progress = useThumbnailProgress()
  const progressKey = thumbnailProgressKey.series(slug)
  const run = progress.run(progressKey)
  const busy = generating || editing

  const generate = async () => {
    setGenerating(true)
    try {
      const result = await progress.track(progressKey, () =>
        getTrpc().thumbnail.generate.mutate({ seriesSlug: slug, userPrompt: direction }),
      )
      await onChanged()
      toast.success('Thumbnail generated', { description: result.hook })
    } catch (err) {
      toast.error('Failed to generate thumbnail', { description: String(err) })
    } finally {
      setGenerating(false)
    }
  }

  // Changes the cover that is already there — uploaded or generated — rather
  // than painting a new one from the chapters. One image call, no hook pick.
  const applyEdit = async () => {
    const instruction = edit.trim()
    if (!instruction) return
    setEditing(true)
    try {
      await progress.track(progressKey, () => getTrpc().thumbnail.edit.mutate({ seriesSlug: slug, instruction }))
      setEdit('')
      await onChanged()
      toast.success('Cover updated')
    } catch (err) {
      toast.error('Failed to edit the cover', { description: String(err) })
    } finally {
      setEditing(false)
    }
  }

  const upload = async () => {
    const filePath = await getTrpc().files.pickPath.mutate()
    if (!filePath) return
    setUploading(true)
    try {
      await getTrpc().series.setThumbnail.mutate({ slug, filePath })
      await onChanged()
      toast.success('Thumbnail uploaded')
    } catch (err) {
      toast.error('Failed to upload thumbnail', { description: String(err) })
    } finally {
      setUploading(false)
    }
  }

  const remove = async () => {
    try {
      await getTrpc().series.removeThumbnail.mutate(slug)
      await onChanged()
      toast.success('Thumbnail removed')
    } catch (err) {
      toast.error('Failed to remove thumbnail', { description: String(err) })
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cover</CardTitle>
        <CardDescription>The series&apos; image on the library grid.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-start gap-4">
        <div className="relative w-56 shrink-0">
          {series.thumbnailUrl ? (
            <img
              src={series.thumbnailUrl}
              alt=""
              className={cn(
                'aspect-video w-full rounded-lg border object-cover transition-opacity duration-500',
                busy && 'opacity-50',
              )}
            />
          ) : (
            <div
              className={cn(
                'screentone flex aspect-video w-full items-center justify-center rounded-lg border text-[12px] text-muted-foreground',
                busy && 'animate-pulse',
              )}
            >
              {busy ? '' : 'No cover yet'}
            </div>
          )}
          {busy && run && (
            <div className="absolute inset-x-2 bottom-2 flex">
              <ThumbnailRunBadge run={run} />
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Button variant="secondary" size="sm" onClick={generate} disabled={busy}>
            {generating ? <Loader2 className="animate-spin" /> : <Sparkles />}
            Generate
          </Button>
          <Button variant="secondary" size="sm" onClick={upload} disabled={busy || uploading}>
            {uploading ? <Loader2 className="animate-spin" /> : <Upload />}
            Upload image
          </Button>
          {series.thumbnailUrl && (
            <Button
              variant="ghost"
              size="sm"
              onClick={remove}
              className="text-muted-foreground hover:text-destructive"
            >
              <X />
              Remove
            </Button>
          )}
        </div>

        <div className="flex w-full flex-col gap-1.5">
          <Label htmlFor="cover-direction">Your direction (optional)</Label>
          <Textarea
            id="cover-direction"
            value={direction}
            onChange={(e) => setDirection(e.target.value)}
            placeholder="e.g. her alone in the burning hall, crown at her feet"
            maxLength={1000}
            rows={2}
            disabled={busy}
          />
        </div>

        {/* Upload an image, then change it in words. Only offered once there is
            something to change — an edit needs a base image to send up. */}
        {series.thumbnailUrl && (
          <div className="flex w-full flex-col gap-1.5">
            <Label htmlFor="cover-edit">Change this image</Label>
            <div className="flex gap-1.5">
              <Input
                id="cover-edit"
                value={edit}
                onChange={(e) => setEdit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void applyEdit()
                }}
                placeholder="e.g. make it night, add rain, remove the text"
                maxLength={MAX_EDIT_INSTRUCTION}
                disabled={busy}
              />
              <Button variant="secondary" onClick={applyEdit} disabled={busy || !edit.trim()}>
                {editing ? <Loader2 className="animate-spin" /> : <Wand2 />}
                Apply
              </Button>
            </div>
            <p className="text-[12px] text-muted-foreground">
              Keeps the picture and changes only what you ask for. Upload your own image first to work from that.
            </p>
          </div>
        )}

        <ThumbnailProgressDialog
          run={run}
          title={editing ? 'Editing the cover' : 'Generating the cover'}
          steps={editing ? EDIT_STEPS : undefined}
        />
      </CardContent>
    </Card>
  )
}

/** The looping background every chapter range's spoken outro is rendered over. */
export function EndCreditsCard({ slug, series, onChanged }: MediaCardProps) {
  const [uploading, setUploading] = useState(false)
  // Any video already on disk is a candidate — an outro loop is exactly the
  // kind of file that gets reused across series, so it belongs in the library
  // rather than being re-uploaded per series.
  const { items: videos } = useAssets({ kind: 'video', origin: 'import', limit: 100 })

  const pickFromLibrary = async (assetId: string) => {
    if (!assetId) return
    setUploading(true)
    try {
      await getTrpc().series.setEndCredits.mutate({ slug, assetId })
      await onChanged()
      toast.success('End-credits background set')
    } catch (err) {
      toast.error('Failed to set end-credits video', { description: String(err) })
    } finally {
      setUploading(false)
    }
  }

  const upload = async () => {
    const filePath = await getTrpc().files.pickPath.mutate()
    if (!filePath) return
    setUploading(true)
    try {
      await getTrpc().series.setEndCredits.mutate({ slug, filePath })
      await onChanged()
      toast.success('End-credits background uploaded')
    } catch (err) {
      toast.error('Failed to upload end-credits video', { description: String(err) })
    } finally {
      setUploading(false)
    }
  }

  const remove = async () => {
    try {
      await getTrpc().series.removeEndCredits.mutate(slug)
      await onChanged()
      toast.success('End-credits background removed')
    } catch (err) {
      toast.error('Failed to remove end-credits video', { description: String(err) })
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>End-credits background</CardTitle>
        <CardDescription>
          The loop every chapter-range video&apos;s outro plays over. Without it, ranges have no outro. The
          file lives in{' '}
          <Link href="/assets" className="underline underline-offset-2 hover:text-foreground">
            Assets
          </Link>
          , so removing it here only detaches it.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-start gap-4">
        {series.endCreditsUrl ? (
          <>
            <video
              src={series.endCreditsUrl}
              controls
              muted
              className="aspect-video w-56 rounded-lg border bg-black object-cover"
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={remove}
              className="text-muted-foreground hover:text-destructive"
            >
              <X />
              Remove
            </Button>
          </>
        ) : (
          <>
            <div className="screentone flex aspect-video w-56 items-center justify-center rounded-lg border text-[12px] text-muted-foreground">
              No background yet
            </div>
            <div className="flex flex-col items-start gap-2">
              <Button variant="secondary" size="sm" onClick={upload} disabled={uploading}>
                {uploading ? <Loader2 className="animate-spin" /> : <Upload />}
                Upload video
              </Button>

              {videos.length > 0 && (
                <Select value="" onValueChange={pickFromLibrary} disabled={uploading}>
                  <SelectTrigger size="sm" className="w-56" aria-label="Use a video from the asset library">
                    <SelectValue placeholder="Or pick one from Assets" />
                  </SelectTrigger>
                  <SelectContent>
                    {videos.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.originalName ?? v.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
