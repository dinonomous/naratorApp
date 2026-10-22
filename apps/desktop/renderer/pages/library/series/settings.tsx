import { useRouter } from 'next/router'
import { useState } from 'react'
import { Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { EndCreditsCard, ThumbnailCard } from '@/components/series/SeriesMedia'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'

/**
 * The series' own media, with the destructive action fenced off at the bottom:
 * deleting is rare, irreversible, and must never sit next to a save button.
 * (How the series is narrated lives on the Narration tab.)
 */
export default function SeriesSettingsPage() {
  return <SeriesLayout>{(ctx) => <Settings {...ctx} />}</SeriesLayout>
}

function Settings({ slug, series, refetchSeries }: SeriesContext) {
  const router = useRouter()
  const [confirm, setConfirm] = useState('')
  const [deleting, setDeleting] = useState(false)

  const deleteSeries = async () => {
    setDeleting(true)
    try {
      await getTrpc().series.remove.mutate({ slug, confirmSlug: confirm.trim() })
      toast.success(`Deleted ${series.title || slug}`)
      await router.replace('/home')
    } catch (err) {
      toast.error('Failed to delete series', { description: String(err) })
      setDeleting(false)
    }
  }

  return (
    <PageBody>
      <div className="space-y-8">
        <Section title="Cover and end credits">
          <div className="grid gap-3 lg:grid-cols-2">
            <ThumbnailCard slug={slug} series={series} onChanged={refetchSeries} />
            <EndCreditsCard slug={slug} series={series} onChanged={refetchSeries} />
          </div>
        </Section>

        <Section title="Video">
          <TextRemovalCard slug={slug} removeText={series.removeText} onChanged={refetchSeries} />
        </Section>

        <Section title="Danger zone">
          <Card className="border-destructive/40">
            <CardHeader>
              <CardTitle className="text-destructive">Delete this series</CardTitle>
              <CardDescription>
                Removes the series and everything under it: every chapter and its panels, all vision, narration and audio results, every
                rendered video, the chapter ranges, the whole cast registry with its reference images, the thumbnail and the end-credits
                clip. Files are deleted from disk. This cannot be undone.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="confirm-slug" className="text-[12px]">
                  Type <span className="font-mono font-semibold text-foreground">{slug}</span> to confirm
                </Label>
                <Input
                  id="confirm-slug"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder={slug}
                  autoComplete="off"
                  className="max-w-sm font-mono"
                />
              </div>
              <Button
                variant="destructive"
                // The server checks this too — the input is a speed bump for
                // the person, not the security boundary.
                disabled={confirm.trim() !== slug || deleting}
                onClick={deleteSeries}
              >
                {deleting ? <Loader2 className="animate-spin" /> : <Trash2 />}I understand, delete this series
              </Button>
            </CardContent>
          </Card>
        </Section>
      </div>
    </PageBody>
  )
}

/** Video-only: the narrator still reads the original panels. Saves on change, like a toggle. */
function TextRemovalCard({ slug, removeText, onChanged }: { slug: string; removeText: string; onChanged: () => void | Promise<void> }) {
  const change = async (value: string) => {
    try {
      await getTrpc().series.update.mutate({ slug, removeText: value as 'off' | 'empty' })
      await onChanged()
    } catch (err) {
      reportError('Text removal setting', err)
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Detected text in panels</CardTitle>
        <CardDescription>
          Erases detected dialogue and sound-effect text in the video, while the narrator still reads the original panels. Unsafe or uncertain
          regions are preserved. Turn it off for a single panel in the editor&apos;s inspector.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Select value={removeText} onValueChange={change}>
          <SelectTrigger className="w-60" aria-label="Detected text in panels">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="off">Keep the text</SelectItem>
            <SelectItem value="empty">Remove detected text</SelectItem>
          </SelectContent>
        </Select>
      </CardContent>
    </Card>
  )
}
