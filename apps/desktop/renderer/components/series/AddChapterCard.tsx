import { useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Add a chapter by URL</CardTitle>
        <CardDescription>
          Scrapes and stitches the page into this chapter&apos;s raw image. This runs
          synchronously and can take up to a minute.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1 space-y-1.5">
            <Label htmlFor="ch-url">Chapter URL</Label>
            <Input
              id="ch-url"
              placeholder="https://www.webtoons.com/…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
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
            {scraping ? (
              <Loader2 className="mr-1 size-4 animate-spin" />
            ) : (
              <Plus className="mr-1 size-4" />
            )}
            {scraping ? 'Scraping…' : 'Scrape & add'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
