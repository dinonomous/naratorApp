import { useEffect, useRef, useState } from 'react'
import { Check, Loader2, X } from 'lucide-react'
import { THUMBNAIL_STEPS, type ThumbnailStep } from '~/features/thumbnail/steps'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import type { ThumbnailRun, ThumbnailStepView } from '@/hooks/useThumbnailProgress'

/** What each step is called on screen. A Record, so a new graph step fails to compile until it has a name. */
const STEP_LABEL: Record<ThumbnailStep, string> = {
  scope: 'Scope the range',
  shortlist: 'Narrow the chapters',
  digest: 'Read the chapters',
  pickHook: 'Pick the moment',
  gatherRefs: 'Cut reference panels',
  writePrompt: 'Write the image prompt',
  render: 'Paint the image',
  review: 'Check the image',
  fix: 'Fix what the check found',
}

/** Steps that only run on some generates; their row is hidden until they start. */
const CONDITIONAL_STEPS: ReadonlySet<ThumbnailStep> = new Set(['shortlist', 'fix'])

/** Lines of a running step kept on screen — oldest faded, newest sliding in. */
const LIVE_LINES = 3

/** Ticks once a second while `active`, for the elapsed timers. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function currentStep(run: ThumbnailRun): ThumbnailStep | undefined {
  return THUMBNAIL_STEPS.find((s) => run.steps[s].status === 'running')
}

/**
 * A generate in flight, step by step, with the lines the terminal shows. The
 * same vocabulary as the chapter pipeline's StageTimeline — a seal-coloured
 * spinner for what is running, a check for what is done, a pulsing bar when
 * there is no count to show — so it reads as the same app.
 */
export function ThumbnailProgress({
  run,
  className,
  steps = THUMBNAIL_STEPS,
}: {
  run: ThumbnailRun
  className?: string
  /** The steps this run actually has. An edit is `['render']` — one image call, no graph. */
  steps?: readonly ThumbnailStep[]
}) {
  const running = !run.failed && currentStep(run) !== undefined
  const now = useNow(!run.failed)
  const scope = steps.includes('scope') ? run.steps.scope.headline : undefined
  // Scope is instant and says one line: it heads the list rather than being a row.
  // Shortlist only appears for ranges big enough to need it.
  const rows = steps.filter((s) => s !== 'scope' && (!CONDITIONAL_STEPS.has(s) || run.steps[s].status !== 'pending'))

  return (
    <div className={cn('rounded-xl bg-fill/60 px-3 py-2.5', className)} aria-live="polite" aria-busy={running}>
      <div className="mb-2 flex items-center justify-between gap-2 text-[12px] text-muted-foreground">
        <span className="truncate" title={scope}>
          {scope ?? 'Starting…'}
        </span>
        <span className="shrink-0 tabular-nums">{elapsed(now - run.startedAt)}</span>
      </div>

      <ol>
        {rows.map((step, i) => (
          <StepRow
            key={step}
            label={STEP_LABEL[step]}
            view={run.steps[step]}
            now={now}
            last={i === rows.length - 1}
            clampHeadline={step === 'pickHook'}
          />
        ))}
      </ol>

      {run.failed && !steps.some((s) => run.steps[s].status === 'failed') && (
        // Failed before any step reported (a missing API key, a bad range): say why here.
        <p className="mt-1 line-clamp-3 text-[12px] text-destructive" data-selectable title={run.failed}>
          {run.failed}
        </p>
      )}

      {run.log.length > 0 && <FullLog log={run.log} />}
    </div>
  )
}

function StepRow({
  label,
  view,
  now,
  last,
  clampHeadline,
}: {
  label: string
  view: ThumbnailStepView
  now: number
  last: boolean
  /** Two lines instead of one: the chosen moment is the line worth reading whole. */
  clampHeadline?: boolean
}) {
  const time = view.startedAt === undefined ? null : elapsed((view.status === 'running' ? now : (view.endedAt ?? now)) - view.startedAt)

  return (
    <li className="relative flex gap-2.5 pb-2.5 last:pb-0">
      {!last && <span aria-hidden="true" className="absolute bottom-0 left-1.75 top-5 w-px bg-border" />}
      <StepMark status={view.status} />

      <div className="min-w-0 flex-1">
        <div className="flex h-4 items-center justify-between gap-2">
          <span className={cn('truncate text-[13px] font-medium', view.status === 'pending' ? 'text-muted-foreground' : 'text-primary')}>
            {label}
          </span>
          {time && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{time}</span>}
        </div>
        <StepDetail view={view} clampHeadline={clampHeadline} />
      </div>
    </li>
  )
}

function StepMark({ status }: { status: ThumbnailStepView['status'] }) {
  const base = 'relative z-10 mt-px grid size-3.5 shrink-0 place-items-center rounded-full ring-2 ring-card'
  switch (status) {
    case 'done':
      return (
        <span className={cn(base, 'bg-success text-white dark:text-background')}>
          <Check className="size-2.5" strokeWidth={3} />
        </span>
      )
    case 'running':
      return (
        <span className={cn(base, 'bg-card text-brand')}>
          <Loader2 className="size-3.5 animate-spin" strokeWidth={2.5} />
        </span>
      )
    case 'failed':
      return (
        <span className={cn(base, 'bg-destructive text-white dark:text-background')}>
          <X className="size-2.5" strokeWidth={3} />
        </span>
      )
    default:
      return (
        <span className={cn(base, 'bg-card')}>
          <span className="size-1.5 rounded-full bg-border" />
        </span>
      )
  }
}

function StepDetail({ view, clampHeadline }: { view: ThumbnailStepView; clampHeadline?: boolean }) {
  if (view.status === 'running') {
    const lines = view.notes.slice(-LIVE_LINES)
    const firstIndex = view.notes.length - lines.length
    return (
      <div className="mt-1 space-y-1">
        {lines.map((line, i) => (
          <p
            // Keyed by position in the whole list, so only a NEW line animates in.
            key={firstIndex + i}
            title={line}
            data-selectable
            className={cn(
              'truncate text-[12px] animate-in fade-in slide-in-from-bottom-1 duration-300',
              i === lines.length - 1 ? 'text-brand' : i === lines.length - 2 ? 'text-muted-foreground' : 'text-faint',
            )}
          >
            {line}
          </p>
        ))}
        <span className="block h-1 w-full overflow-hidden rounded-full bg-fill">
          <span className="block h-full w-1/3 animate-pulse rounded-full bg-brand/50" />
        </span>
      </div>
    )
  }
  if (view.status === 'failed') {
    return (
      <p className="mt-0.5 line-clamp-2 text-[12px] text-destructive" title={view.error} data-selectable>
        {view.error || 'Failed'}
      </p>
    )
  }
  if (view.status === 'done' && view.headline) {
    return (
      <p
        title={view.headline}
        data-selectable
        className={cn('mt-0.5 text-[12px] text-muted-foreground', clampHeadline ? 'line-clamp-2' : 'truncate')}
      >
        {view.headline}
      </p>
    )
  }
  return null
}

/** Everything the run said, like the terminal — closed by default, follows the tail while open. */
function FullLog({ log }: { log: ThumbnailRun['log'] }) {
  const [open, setOpen] = useState(false)
  const endRef = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: 'nearest' })
  }, [open, log.length])

  return (
    <details className="group mt-2 border-t pt-2" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer list-none text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">Show full log</span>
        <span className="hidden group-open:inline">Hide full log</span>
        <span className="ml-1 tabular-nums text-faint">· {log.length} lines</span>
      </summary>
      <ol className="custom-scrollbar mt-1.5 max-h-48 space-y-0.5 overflow-y-auto pr-1" data-selectable>
        {log.map((entry, i) => (
          <li key={i} ref={i === log.length - 1 ? endRef : undefined} className="flex gap-2 text-[11px] leading-[1.45]">
            <span className="w-18 shrink-0 truncate font-mono text-faint">{entry.step}</span>
            <span className="min-w-0 wrap-break-word text-muted-foreground">{entry.text}</span>
          </li>
        ))}
      </ol>
    </details>
  )
}

/**
 * The one-line version for the image slot: which step is running and for how
 * long. Sits over the old thumbnail (or the screentone) while a new one is made.
 */
export function ThumbnailRunBadge({ run }: { run: ThumbnailRun }) {
  const step = currentStep(run)
  const view = step ? run.steps[step] : undefined
  const now = useNow(Boolean(step) && !run.failed)
  if (run.failed) {
    return (
      <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-card/90 px-2.5 text-[12px] text-destructive shadow-sm backdrop-blur">
        <X className="size-3" strokeWidth={3} />
        Failed
      </span>
    )
  }
  return (
    <span className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full bg-card/90 px-2.5 text-[12px] text-foreground shadow-sm backdrop-blur">
      <Loader2 className="size-3 shrink-0 animate-spin text-brand" strokeWidth={2.5} />
      <span className="truncate">{step ? STEP_LABEL[step] : 'Starting'}…</span>
      {view?.startedAt !== undefined && (
        <span className="shrink-0 tabular-nums text-muted-foreground">{elapsed(now - view.startedAt)}</span>
      )}
    </span>
  )
}

/**
 * The step list as a dialog: it opens itself when a run starts, and closing it
 * is just closing a window — the run lives in the main process and keeps going
 * either way, which is what the description says out loud. While a closed
 * dialog has a run behind it, a pill offers it back.
 *
 * One component for both paths: a generate shows every step, an edit passes
 * `steps={['render']}` because it is one image call with no graph in front of it.
 */
export function ThumbnailProgressDialog({
  run,
  title,
  steps,
}: {
  run: ThumbnailRun | undefined
  title: string
  steps?: readonly ThumbnailStep[]
}) {
  const [open, setOpen] = useState(false)
  // Keyed on the run's start, so each press opens it again — including after
  // the user closed the previous one.
  const startedAt = run?.startedAt
  useEffect(() => {
    if (startedAt !== undefined) setOpen(true)
  }, [startedAt])

  if (!run) return null
  return (
    <>
      {!open && (
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          {run.failed ? <X className="text-destructive" /> : <Loader2 className="animate-spin" />}
          {run.failed ? 'Show what failed' : 'Show progress'}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {run.failed ? 'It stopped here.' : 'Closing this window does not stop it — it runs in the background.'}
            </DialogDescription>
          </DialogHeader>
          <ThumbnailProgress run={run} steps={steps} />
        </DialogContent>
      </Dialog>
    </>
  )
}
