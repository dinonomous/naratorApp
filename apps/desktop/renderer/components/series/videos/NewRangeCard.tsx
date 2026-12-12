import { useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Chapter = RouterOutputs['chapters']['list'][number]

/** The first tile of the Videos grid: the way to make another range. */
export function NewRangeCard({
  chapters,
  seriesSlug,
  onChanged,
}: {
  chapters: Chapter[]
  seriesSlug: string
  onChanged: () => void | Promise<void>
}) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [label, setLabel] = useState('')
  const [labelTouched, setLabelTouched] = useState(false)
  const [creating, setCreating] = useState(false)

  const readyChapters = chapters.filter((c) => c.videoUrl)

  // A range is picked by its ends, not 121 checkboxes; what's inside is shown
  // back before anything is created, including which chapters can't join yet.
  const lo = Number(from)
  const hi = Number(to)
  const bounded = from !== '' && to !== '' && lo <= hi
  // Side stories stay out of a range unless someone makes them main (plan 37 K1).
  const between = bounded ? chapters.filter((c) => c.chapterNumber >= lo && c.chapterNumber <= hi) : []
  const inRange = between.filter((c) => c.kind === 'main').sort((a, b) => a.chapterNumber - b.chapterNumber)
  const leftOut = between.length - inRange.length
  const missing = inRange.filter((c) => !c.videoUrl).map((c) => c.chapterNumber)
  const canCreate = inRange.length > 0 && missing.length === 0
  const suggestedLabel = !bounded ? '' : lo === hi ? `Chapter ${lo}` : `Chapters ${lo}-${hi}`

  const preview = !bounded
    ? from !== '' && to !== ''
      ? 'The first chapter must come before the last.'
      : 'Pick the first and last chapter.'
    : inRange.length === 0
      ? 'No chapters in that range.'
      : missing.length > 0
        ? `${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ` and ${missing.length - 6} more` : ''} ${missing.length === 1 ? 'has' : 'have'} no video yet.`
        : `${inRange.length} chapter video${inRange.length === 1 ? '' : 's'} ready to join${leftOut ? `, ${leftOut} side stor${leftOut === 1 ? 'y' : 'ies'} left out` : ''}.`

  const createRange = async () => {
    if (!canCreate) return
    setCreating(true)
    try {
      await getTrpc().chapterRanges.create.mutate({
        seriesSlug,
        chapterIds: inRange.map((c) => c.id),
        label: labelTouched ? label.trim() : undefined,
      })
      setFrom('')
      setTo('')
      setLabel('')
      setLabelTouched(false)
      await onChanged()
      toast.success('Range created — render it to build the video')
    } catch (err) {
      reportError('Failed to create range', err)
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="flex flex-col rounded-xl border border-dashed bg-card p-4">
      <p className="title-serif text-[16px]">New video</p>
      <p className="mt-0.5 text-[12px] text-muted-foreground">Join rendered chapters into one upload.</p>
      {readyChapters.length === 0 ? (
        <p className="mt-auto pt-6 text-[12px] text-muted-foreground">
          No chapter has a rendered video yet. Run one through the video stage first.
        </p>
      ) : (
        <div className="mt-4 flex flex-1 flex-col gap-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="range-from">From chapter</Label>
              <Input
                id="range-from"
                type="number"
                min={1}
                placeholder={String(readyChapters[0].chapterNumber)}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="range-to">To chapter</Label>
              <Input
                id="range-to"
                type="number"
                min={1}
                placeholder={String(readyChapters[readyChapters.length - 1].chapterNumber)}
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="range-label">Title</Label>
            <Input
              id="range-label"
              placeholder={suggestedLabel || 'Chapters 7-12'}
              value={labelTouched ? label : suggestedLabel}
              onChange={(e) => {
                setLabel(e.target.value)
                setLabelTouched(true)
              }}
            />
          </div>
          <p className={`text-[12px] ${missing.length > 0 ? 'text-warning' : 'text-muted-foreground'}`}>{preview}</p>
          <Button className="mt-auto" onClick={createRange} disabled={!canCreate || creating}>
            {creating ? <Loader2 className="animate-spin" /> : <Plus />}
            Create video
          </Button>
        </div>
      )}
    </div>
  )
}
