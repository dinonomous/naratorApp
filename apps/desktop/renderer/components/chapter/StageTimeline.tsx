import { AlertTriangle, Check, Loader2, Minus, Play, RotateCw, X } from 'lucide-react'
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
  selected,
  onSelect,
  notes,
}: {
  stages: StageState[]
  running: boolean
  onRunStage?: (stage: ChapterStage) => void
  /** The stage whose view is open beside the pipeline. */
  selected?: ChapterStage | null
  /** Only stages with a view are selectable; absent means "none". */
  onSelect?: { canSelect: (stage: ChapterStage) => boolean; select: (stage: ChapterStage) => void }
  /** A finished stage that is out of date: a warning mark on its tile and this text under its name. */
  notes?: Partial<Record<ChapterStage, string>>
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

        const selectable = onSelect?.canSelect(s.stage) ?? false
        // A button when it opens a view, a plain row otherwise. The run button
        // is its sibling, never its child: a button can't hold a button.
        const Row = selectable ? 'button' : 'div'

        return (
          <li key={s.stage}>
            <div className="group relative pb-3.5">
              {next && <span aria-hidden="true" className="absolute bottom-0 left-3 top-7 w-px bg-border" />}
              <Row
                {...(selectable && {
                  type: 'button' as const,
                  onClick: () => onSelect?.select(s.stage),
                  'aria-pressed': selected === s.stage,
                  title: selected === s.stage ? `Close ${info.label}` : `Open ${info.label}`,
                })}
                // Negative margin + matching padding: the highlight gets room
                // without moving the tile off the timeline's line.
                className={cn(
                  '-mx-2 -my-1.5 flex w-[calc(100%+1rem)] gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-200',
                  selectable && 'cursor-pointer outline-none hover:bg-fill/60 focus-visible:ring-2 focus-visible:ring-ring/60',
                  selected === s.stage && 'bg-fill shadow-[inset_0_0_0_1px_var(--border)] hover:bg-fill',
                )}
              >
                <span
                  className={cn('relative self-start transition-transform duration-200 ease-out', selectable && 'group-hover:scale-[1.06]')}
                >
                  <StageTile stage={s.stage} muted={s.status === 'pending' || s.status === 'cancelled'} />
                  <StatusMark status={s.status === 'done' && notes?.[s.stage] ? 'outdated' : s.status} />
                </span>

                <span className="block min-w-0 flex-1">
                  <span
                    className={cn(
                      'flex h-6 items-center text-[13px] font-medium',
                      s.status === 'pending' ? 'text-muted-foreground' : 'text-primary',
                    )}
                  >
                    {info.label}
                  </span>
                  <StepDetail state={s} does={info.does} note={notes?.[s.stage]} />
                </span>
              </Row>

              {onRunStage && !running && (
                <button
                  type="button"
                  onClick={() => onRunStage(s.stage)}
                  title={s.stage === 'chunk' ? 'Detect panels again' : `Run from ${info.label}`}
                  aria-label={s.stage === 'chunk' ? 'Re-chunk' : `Run from ${info.label}`}
                  className="absolute right-0 top-0 flex h-6 translate-x-1 items-center gap-1 rounded-full px-2 text-[11px] text-muted-foreground opacity-0 outline-none transition-[opacity,transform,background-color] duration-200 hover:bg-fill-hover hover:text-foreground focus-visible:translate-x-0 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/60 group-hover:translate-x-0 group-hover:opacity-100"
                >
                  {s.status === 'pending' ? <Play className="size-3" /> : <RotateCw className="size-3" />}
                  {s.stage === 'chunk' ? 'Re-chunk' : 'Run from here'}
                </button>
              )}
            </div>

            {checkpoint && <Checkpoint label={checkpoint} active={pausedHere} />}
          </li>
        )
      })}
    </ol>
  )
}

const STATUS_MARKS: Partial<Record<StageStatus | 'outdated', { tone: string; icon: React.ReactNode }>> = {
  outdated: { tone: 'bg-warning text-white dark:text-background', icon: <AlertTriangle className="size-2" strokeWidth={3} /> },
  done: { tone: 'bg-success text-white dark:text-background', icon: <Check className="size-2.5" strokeWidth={3} /> },
  running: { tone: 'bg-card text-brand', icon: <Loader2 className="size-3.5 animate-spin" strokeWidth={2.5} /> },
  failed: { tone: 'bg-destructive text-white dark:text-background', icon: <X className="size-2.5" strokeWidth={3} /> },
  cancelled: { tone: 'bg-fill-hover text-muted-foreground', icon: <Minus className="size-2.5" strokeWidth={3} /> },
}

/** A small badge on the tile's corner: the stage's status without a second column. */
function StatusMark({ status }: { status: StageStatus | 'outdated' }) {
  const mark = STATUS_MARKS[status]
  if (!mark) return null
  return (
    <span className={cn('absolute -bottom-1 -right-1 grid size-3.5 place-items-center rounded-full ring-2 ring-card', mark.tone)}>
      {mark.icon}
    </span>
  )
}

function StepDetail({ state, does, note }: { state: StageState; does: string; note?: string }) {
  if (state.status === 'running') {
    const hasCount = state.total !== undefined && state.total > 0
    const percent = hasCount ? Math.min(100, Math.round(((state.current ?? 0) / state.total!) * 100)) : 0
    return (
      <span className="mt-0.5 block space-y-1.5">
        <span className="block text-[12px] tabular-nums text-brand">
          {!hasCount ? 'Starting…' : state.stage === 'chunk' ? `${percent}% scanned` : `${state.current ?? 0} of ${state.total} panels`}
        </span>
        <span className="block h-1 w-full overflow-hidden rounded-full bg-fill">
          {hasCount ? (
            <span className="block h-full rounded-full bg-brand transition-[width] duration-300" style={{ width: `${percent}%` }} />
          ) : (
            <span className="block h-full w-1/3 animate-pulse rounded-full bg-brand/50" />
          )}
        </span>
      </span>
    )
  }
  if (state.status === 'failed') {
    return (
      <span className="mt-0.5 line-clamp-2 text-[12px] text-destructive" title={state.error ?? undefined} data-selectable>
        {state.error || 'Failed'}
      </span>
    )
  }
  if (note && state.status === 'done') return <span className="block text-[12px] font-medium text-warning">{note}</span>
  return <span className="block text-[12px] text-muted-foreground">{does}</span>
}

/**
 * Where a person steps in: the straight timeline breaks and a hand-drawn wave
 * runs across it. Seal-coloured and bolder while the run is waiting there.
 */
function Checkpoint({ label, active }: { label: string; active: boolean }) {
  return (
    <div className={cn('mb-3 flex items-center gap-2 rounded-lg', active ? 'bg-brand/8 px-2 py-1.5 text-brand' : 'text-brand/50')}>
      <span aria-hidden="true" className={cn('squiggle w-5 shrink-0', active && 'scale-y-125')} />
      <span className={cn('shrink-0 text-[12px]', active ? 'font-medium' : 'text-muted-foreground')}>
        {active ? `Paused — ${label.toLowerCase()}` : label}
      </span>
      <span aria-hidden="true" className={cn('squiggle min-w-4 flex-1', active && 'scale-y-125')} />
    </div>
  )
}
