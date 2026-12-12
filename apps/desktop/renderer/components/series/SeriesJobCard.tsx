import { useEffect, useState } from 'react'
import { Pause, Play, Square } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useQuery } from '@/hooks/useQuery'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Job = NonNullable<RouterOutputs['seriesJobs']['get']>

const CHIP = {
  complete: 'success',
  running: 'brand',
  failed: 'destructive',
  review: 'warning',
  pending: 'secondary',
  'not pulled': 'outline',
} as const

function stepText(job: Job): string {
  const { step } = job
  if (job.state === 'done') return 'Every chapter is finished.'
  if (job.state === 'failed') return job.pausedReason ?? 'Stopped.'
  if (job.state === 'paused') return job.pausedReason ?? 'Paused.'
  switch (step.kind) {
    case 'chunk':
      return `Chapter ${step.chapter}: finding panels`
    case 'classify':
      return `Chapter ${step.chapter}: checking whether it is a side story`
    case 'run':
      return `Chapter ${step.chapter}: running the pipeline`
    case 'range':
      return step.phase === 'render' ? 'Rendering the range video' : 'Making the range: intro and outro'
    case 'wait':
      return step.reason
    default:
      return 'Working'
  }
}

/** "Make the video": runs a range of chapters, one after another, as a durable series job (plan 37). */
export function SeriesJobCard({ slug, chapters }: { slug: string; chapters: { chapterNumber: number; status: string }[] }) {
  const { data: job, refetch } = useQuery<Job | null>(() => getTrpc().seriesJobs.get.query({ seriesSlug: slug }), [slug], null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [skip, setSkip] = useState('')
  const [fallback, setFallback] = useState<'wait' | 'notify' | 'api'>('wait')
  const [minutes, setMinutes] = useState('15')
  const [castReview, setCastReview] = useState<'gate' | 'stop'>('gate')
  const [target, setTarget] = useState<'chapters' | 'range'>('chapters')
  const [thumbnail, setThumbnail] = useState(false)
  const [busy, setBusy] = useState(false)
  const open = job?.state === 'running' || job?.state === 'paused'

  useEffect(() => {
    if (job?.state !== 'running') return
    const t = setInterval(() => void refetch(), 4000)
    return () => clearInterval(t)
  }, [job?.state, refetch])

  const numbers = chapters.map((c) => c.chapterNumber)
  const defaultFrom = Math.min(
    ...chapters
      .filter((c) => c.status !== 'complete')
      .map((c) => c.chapterNumber)
      .concat(Math.max(...numbers, 1)),
  )
  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
      await refetch()
    } catch (err) {
      reportError(what, err)
    } finally {
      setBusy(false)
    }
  }
  const input = { seriesSlug: slug }
  const start = () => {
    const skipped = skip
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number)
    if (skipped.some((n) => !Number.isInteger(n)))
      return reportError('Could not start', new Error('Skip takes chapter numbers separated by commas'))
    void act('Could not start the job', () =>
      getTrpc().seriesJobs.start.mutate({
        ...input,
        from: Number(from) || defaultFrom,
        to: Number(to) || null,
        skip: skipped,
        policy: { modelFallback: fallback, fallbackMinutes: Number(minutes) || 15, castReview, target, thumbnail },
      }),
    )
  }

  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      {open || !chapters.length ? null : (
        <div className="flex flex-wrap items-end gap-3">
          {(
            [
              ['From', from, setFrom, String(defaultFrom), 'w-20'],
              ['To', to, setTo, 'last', 'w-20'],
              ['Skip', skip, setSkip, 'e.g. 64, 65', 'w-36'],
            ] as const
          ).map(([label, value, set, placeholder, width]) => (
            <div key={label} className="space-y-1">
              <Label className="text-[12px] text-muted-foreground">{label}</Label>
              <Input value={value} onChange={(e) => set(e.target.value)} placeholder={placeholder} className={width} inputMode="numeric" />
            </div>
          ))}
          <div className="space-y-1">
            <Label className="text-[12px] text-muted-foreground">If no agent answers</Label>
            <div className="flex items-center gap-2">
              <Select value={fallback} onValueChange={(v) => setFallback(v as typeof fallback)}>
                <SelectTrigger className="w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="wait">Wait</SelectItem>
                  <SelectItem value="notify">Notify me</SelectItem>
                  <SelectItem value="api">Use my API model (bills your key)</SelectItem>
                </SelectContent>
              </Select>
              {fallback !== 'wait' && (
                <>
                  <span className="text-[12px] text-muted-foreground">after</span>
                  <Input
                    value={minutes}
                    onChange={(e) => setMinutes(e.target.value)}
                    className="w-16"
                    inputMode="numeric"
                    aria-label="Minutes"
                  />
                  <span className="text-[12px] text-muted-foreground">min</span>
                </>
              )}
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-[12px] text-muted-foreground">Face review</Label>
            <Select value={castReview} onValueChange={(v) => setCastReview(v as typeof castReview)}>
              <SelectTrigger className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="gate">Gate (stop only if unsure)</SelectItem>
                <SelectItem value="stop">Always stop</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-[12px] text-muted-foreground">Ends with</Label>
            <Select value={target} onValueChange={(v) => setTarget(v as typeof target)}>
              <SelectTrigger className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="chapters">Chapter videos</SelectItem>
                <SelectItem value="range">One range video</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {target === 'range' && (
            <label className="flex items-center gap-2 pb-2 text-[13px]">
              <Checkbox checked={thumbnail} onCheckedChange={(v) => setThumbnail(v === true)} />
              Make its thumbnail (bills OpenRouter)
            </label>
          )}
          <Button size="sm" onClick={start} disabled={busy}>
            <Play /> Make the video
          </Button>
        </div>
      )}

      {job && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <Badge
              variant={
                job.state === 'running' ? 'brand' : job.state === 'done' ? 'success' : job.state === 'failed' ? 'destructive' : 'warning'
              }
            >
              {job.state}
            </Badge>
            <span className="text-muted-foreground">{stepText(job)}</span>
            {open && (
              <span className="ml-auto flex gap-2">
                {job.state === 'running' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void act('Could not pause', () => getTrpc().seriesJobs.pause.mutate(input))}
                  >
                    <Pause /> Pause
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void act('Could not resume', () => getTrpc().seriesJobs.resume.mutate(input))}
                  >
                    <Play /> Resume
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void act('Could not cancel', () => getTrpc().seriesJobs.cancel.mutate(input))}
                >
                  <Square /> Cancel
                </Button>
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {job.chapters.map((c) => (
              <Badge key={c.number} variant={CHIP[c.status]} title={c.error ?? c.status}>
                {c.number} · {c.status}
              </Badge>
            ))}
          </div>
          {job.chapters.some((c) => c.flags.length) && (
            <ul className="space-y-0.5 text-[12px] text-muted-foreground">
              {job.chapters.flatMap((c) =>
                c.flags.map((f) => (
                  <li key={`${c.number}-${f}`}>
                    Chapter {c.number}: {f}
                  </li>
                )),
              )}
            </ul>
          )}
          {job.interventions > 0 && (
            <p className="text-[12px] text-muted-foreground">
              {job.interventions} intervention{job.interventions > 1 ? 's' : ''} so far (flags and review stops)
            </p>
          )}
        </div>
      )}
    </div>
  )
}
