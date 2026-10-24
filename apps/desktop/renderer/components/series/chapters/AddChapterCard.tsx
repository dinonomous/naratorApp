import { useState } from 'react'
import { ImagePlus, Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getTrpc } from '@/lib/trpc'

/**
 * One-off chapter add: by URL, for sources with no chapter listing (or a
 * chapter the listing missed), or from image files on disk, for a comic you
 * own or have permission to use. The bulk path is Browse → import, and the
 * refresh path is "Sync chapters" on the chapters page.
 */
export function AddChapterCard({ seriesSlug, onAdded }: { seriesSlug: string; onAdded: () => void | Promise<void> }) {
  const [url, setUrl] = useState('')
  const [number, setNumber] = useState('')
  const [busy, setBusy] = useState<'url' | 'files' | null>(null)

  const add = async () => {
    if (!number || !url.trim()) return
    setBusy('url')
    try {
      const result = await getTrpc().chapters.scrapeAndRegister.mutate({
        seriesSlug,
        chapterNumber: Number(number),
        url: url.trim(),
      })
      await onAdded()
      setNumber('')
      setUrl('')
      toast.success(`Chapter ${result.chapter.chapterNumber} scraped (${result.panelCount} panels)`, {
        description: 'Open it to run chunk and the rest of the pipeline.',
      })
    } catch (err) {
      reportError('Failed to scrape chapter', err)
    } finally {
      setBusy(null)
    }
  }

  const addFiles = async () => {
    if (!number) return
    setBusy('files')
    try {
      const result = await getTrpc().chapters.importFiles.mutate({ seriesSlug, chapterNumber: Number(number) })
      if (!result) return
      await onAdded()
      setNumber('')
      toast.success(`Chapter ${result.chapter.chapterNumber} added from ${result.files} ${result.files === 1 ? 'image' : 'images'}`, {
        description: 'Pages are stacked in filename order. Open it to run chunk and the rest of the pipeline.',
      })
    } catch (err) {
      reportError('Failed to add chapter from images', err)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-[12px] text-muted-foreground">
        Pull a chapter the source listing missed (this can take up to a minute), or choose its pages from your computer for a comic you own
        or have permission to use.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-24 space-y-1.5">
          <Label htmlFor="ch-num">Number</Label>
          <Input id="ch-num" placeholder="1" type="number" min={1} value={number} onChange={(e) => setNumber(e.target.value)} />
        </div>
        <div className="min-w-60 flex-1 space-y-1.5">
          <Label htmlFor="ch-url">Chapter URL</Label>
          <Input id="ch-url" placeholder="https://www.webtoons.com/…" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <Button onClick={add} disabled={busy !== null || !number || !url.trim()}>
          {busy === 'url' ? <Loader2 className="animate-spin" /> : <Plus />}
          {busy === 'url' ? 'Pulling…' : 'Pull and add'}
        </Button>
        <Button variant="secondary" onClick={addFiles} disabled={busy !== null || !number}>
          {busy === 'files' ? <Loader2 className="animate-spin" /> : <ImagePlus />}
          {busy === 'files' ? 'Adding…' : 'Choose images…'}
        </Button>
      </div>
    </div>
  )
}
