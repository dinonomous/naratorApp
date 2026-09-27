import { useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getTrpc } from '@/lib/trpc'

/**
 * One-off chapter add by URL, for sources with no chapter listing (or a
 * chapter the listing missed). The bulk path is Browse → import, and the
 * refresh path is "Sync chapters" on the chapters page.
 */
export function AddChapterCard({
  seriesSlug,
  onAdded,
}: {
  seriesSlug: string
  onAdded: () => void | Promise<void>
}) {
  const [url, setUrl] = useState('')
  const [number, setNumber] = useState('')
  const [scraping, setScraping] = useState(false)

  const add = async () => {
    if (!number || !url.trim()) return
    setScraping(true)
    try {
      const result = await getTrpc().chapters.scrapeAndRegister.mutate({
        seriesSlug,
        chapterNumber: Number(number),
        url: url.trim(),
      })
      await onAdded()
      setNumber('')
      setUrl('')
      toast.success(
        `Chapter ${result.chapter.chapterNumber} scraped (${result.panelCount} panels)`,
        { description: 'Open it to run chunk and the rest of the pipeline.' },
      )
    } catch (err) {
      toast.error('Failed to scrape chapter', { description: String(err) })
    } finally {
      setScraping(false)
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-[12px] text-muted-foreground">
        For a chapter the source listing missed, or a source with no listing. Scrapes and stitches the page;
        this can take up to a minute.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[240px] flex-1 space-y-1.5">
          <Label htmlFor="ch-url">Chapter URL</Label>
          <Input id="ch-url" placeholder="https://www.webtoons.com/…" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <div className="w-24 space-y-1.5">
          <Label htmlFor="ch-num">Number</Label>
          <Input
            id="ch-num"
            placeholder="1"
            type="number"
            min={1}
            value={number}
            onChange={(e) => setNumber(e.target.value)}
          />
        </div>
        <Button onClick={add} disabled={scraping || !number || !url.trim()}>
          {scraping ? <Loader2 className="animate-spin" /> : <Plus />}
          {scraping ? 'Pulling…' : 'Pull and add'}
        </Button>
      </div>
    </div>
  )
}
