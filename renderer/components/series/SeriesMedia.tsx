import { useState } from 'react'
import Link from 'next/link'
import { Loader2, Sparkles, Upload, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useAssets } from '@/hooks/useAssets'
import { getTrpc } from '@/lib/trpc'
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

  const generate = async () => {
    setGenerating(true)
    try {
      const result = await getTrpc().thumbnail.generate.mutate({ seriesSlug: slug })
      await onChanged()
      toast.success('Thumbnail generated', { description: result.hook })
    } catch (err) {
      toast.error('Failed to generate thumbnail', { description: String(err) })
    } finally {
      setGenerating(false)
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
        <CardTitle className="text-base">Series thumbnail</CardTitle>
        <CardDescription>
          Used on the library grid and as the base image for every range&apos;s part badge.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-start gap-4">
        {series.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={series.thumbnailUrl}
            alt=""
            className="aspect-video w-56 rounded-md border object-cover"
          />
        ) : (
          <div className="flex aspect-video w-56 items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground">
            No thumbnail
          </div>
        )}

        <div className="flex flex-col gap-2">
          <Button variant="outline" size="sm" onClick={generate} disabled={generating}>
            {generating ? (
              <Loader2 className="mr-2 size-4 animate-spin" />
            ) : (
              <Sparkles className="mr-2 size-4" />
            )}
            Generate with AI
          </Button>
          <Button variant="outline" size="sm" onClick={upload} disabled={uploading}>
            {uploading ? (
              <Loader2 className="mr-2 size-4 animate-spin" />
            ) : (
              <Upload className="mr-2 size-4" />
            )}
            Upload image
          </Button>
          {series.thumbnailUrl && (
            <Button
              variant="ghost"
              size="sm"
              onClick={remove}
              className="text-destructive hover:text-destructive"
            >
              <X className="mr-2 size-4" />
              Remove
            </Button>
          )}
        </div>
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
        <CardTitle className="text-base">End-credits background</CardTitle>
        <CardDescription>
          Set once and reused by every range in this series. Without it, ranges render with no
          outro. The file lives in{' '}
          <Link href="/assets" className="underline underline-offset-2 hover:text-foreground">
            Assets
          </Link>
          , so removing it here only detaches it.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-start gap-4">
        {series.endCreditsUrl ? (
          <>
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video
              src={series.endCreditsUrl}
              controls
              muted
              className="aspect-video w-56 rounded-md border object-cover"
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={remove}
              className="text-destructive hover:text-destructive"
            >
              <X className="mr-2 size-4" />
              Remove
            </Button>
          </>
        ) : (
          <>
            <div className="flex aspect-video w-56 items-center justify-center rounded-md border border-dashed text-sm text-muted-foreground">
              No background
            </div>
            <div className="space-y-2">
              <Button variant="outline" size="sm" onClick={upload} disabled={uploading}>
                {uploading ? (
                  <Loader2 className="mr-2 size-4 animate-spin" />
                ) : (
                  <Upload className="mr-2 size-4" />
                )}
                Upload video
              </Button>

              {videos.length > 0 && (
                <select
                  className="h-8 w-56 rounded-md border bg-background px-2 text-xs"
                  value=""
                  onChange={(e) => pickFromLibrary(e.target.value)}
                  disabled={uploading}
                  aria-label="Use a video from the asset library"
                >
                  <option value="">Or pick from Assets…</option>
                  {videos.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.originalName ?? v.id}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
