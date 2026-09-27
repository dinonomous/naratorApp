import { Check, Loader2, Minus, Play, RotateCw, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { StageTile } from '@/components/StageTile'
import { STAGE_INFO, reviewAfter, type ChapterStage } from '@/lib/stages'
import type { StageState, StageStatus } from '@/hooks/usePipelineRun'

/**
 * The chapter's stages as a vertical stepper, each led by its stage tile. A
 * review checkpoint sits after each stage the run stops at, drawn as a seal
 * stamp — filled when the run is paused there, so "why did it stop?" is
 * answered where the eye already is.
 */
export function StageTimeline({
  stages,
  running,
  onRunStage,
}: {
  stages: StageState[]
  running: boolean
  onRunStage?: (stage: ChapterStage) => void
}) {
  return (
    <ol>
      {stages.map((s, i) => {
        const info = STAGE_INFO[s.stage]
        const next = stages[i + 1]
        const checkpoint = next ? reviewAfter(s.stage) : null
        // Paused only if nothing after the checkpoint has been tried — not failed,
        // and not a chapter whose later stages ran before this stage existed.
        const pausedHere =
          Boolean(checkpoint) && !running && s.status === 'done' && stages.slice(i + 1).every((x) => x.status === 'pending')

        return (
          <li key={s.stage}>
            <div className="group relative flex gap-2.5 pb-3">
              {next && <span aria-hidden="true" className="absolute bottom-0 left-3 top-7 w-px bg-border" />}
              <span className="relative self-start">
                <StageTile stage={s.stage} muted={s.status === 'pending' || s.status === 'cancelled'} />
                <StatusMark status={s.status} />
              </span>

              <div className="min-w-0 flex-1">
                <div className="flex h-6 items-center gap-2">
                  <span
                    className={cn(
                      'text-[13px] font-medium',
                      s.status === 'pending' ? 'text-muted-foreground' : 'text-primary',
                    )}
                  >
                    {info.label}
                  </span>
                  {onRunStage && !running && (
                    <button
                      type="button"
                      onClick={() => onRunStage(s.stage)}
                      title={s.stage === 'chunk' ? 'Detect panels again' : `Run from ${info.label}`}
                      aria-label={s.stage === 'chunk' ? 'Re-chunk' : `Run from ${info.label}`}
                      className="ml-auto flex h-6 items-center gap-1 rounded-full px-2 text-[11px] text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-fill hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/60 group-hover:opacity-100"
                    >
                      {s.status === 'pending' ? <Play className="size-3" /> : <RotateCw className="size-3" />}
                      {s.stage === 'chunk' ? 'Re-chunk' : 'Run from here'}
                    </button>
                  )}
                </div>
                <StepDetail state={s} does={info.does} />
              </div>
            </div>

            {checkpoint && <Checkpoint label={checkpoint} active={pausedHere} />}
          </li>
        )
      })}
    </ol>
  )
}

/** A small badge on the tile's corner: the stage's status without a second column. */
function StatusMark({ status }: { status: StageStatus }) {
  const base = 'absolute -bottom-1 -right-1 grid size-3.5 place-items-center rounded-full ring-2 ring-card'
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
    case 'cancelled':
      return (
        <span className={cn(base, 'bg-fill-hover text-muted-foreground')}>
          <Minus className="size-2.5" strokeWidth={3} />
        </span>
      )
    default:
      return null
  }
}

function StepDetail({ state, does }: { state: StageState; does: string }) {
  if (state.status === 'running') {
    const hasCount = state.total !== undefined && state.total > 0
    const percent = hasCount ? Math.min(100, Math.round(((state.current ?? 0) / state.total!) * 100)) : 0
    return (
      <div className="mt-0.5 space-y-1.5">
        <p className="text-[12px] tabular-nums text-brand">
          {!hasCount
            ? 'Starting…'
            : state.stage === 'chunk'
              ? `${percent}% scanned`
              : `${state.current ?? 0} of ${state.total} panels`}
        </p>
        <div className="h-1 w-full overflow-hidden rounded-full bg-fill">
          {hasCount ? (
            <div className="h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${percent}%` }} />
          ) : (
            <div className="h-full w-1/3 animate-pulse rounded-full bg-brand/50" />
          )}
        </div>
      </div>
    )
  }
  if (state.status === 'failed') {
    return (
      <p className="mt-0.5 line-clamp-2 text-[12px] text-destructive" title={state.error ?? undefined} data-selectable>
        {state.error || 'Failed'}
      </p>
    )
  }
  return <p className="text-[12px] text-muted-foreground">{does}</p>
}

/**
 * Where a person steps in: the straight timeline breaks and a hand-drawn wave
 * runs across it. Seal-coloured and bolder while the run is waiting there.
 */
function Checkpoint({ label, active }: { label: string; active: boolean }) {
  return (
    <div
      className={cn(
        'mb-3 flex items-center gap-2 rounded-lg',
        active ? 'bg-brand/8 px-2 py-1.5 text-brand' : 'text-brand/50',
      )}
    >
      <span aria-hidden="true" className={cn('squiggle w-5 shrink-0', active && 'scale-y-125')} />
      <span className={cn('shrink-0 text-[12px]', active ? 'font-medium' : 'text-muted-foreground')}>
        {active ? `Paused — ${label.toLowerCase()}` : label}
      </span>
      <span aria-hidden="true" className={cn('squiggle min-w-4 flex-1', active && 'scale-y-125')} />
    </div>
  )
}
