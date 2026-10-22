import { useState } from 'react'
import { ArrowRight, ChevronDown, Download, Loader2, RefreshCw, RotateCw, ScanFace, Scissors, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Checkbox } from '@/components/ui/checkbox'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { StageTimeline } from '@/components/StageTimeline'
import { OPTIONAL_STAGES, STAGE_INFO, STAGE_ORDER, type ChapterStage } from '@/lib/stages'
import type { usePipelineRun } from '@/hooks/usePipelineRun'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Chapter = RouterOutputs['chapters']['getByNumber']

type PipelineSidebarProps = {
  chapter: Chapter | null
  panelsCount: number
  pipeline: ReturnType<typeof usePipelineRun>
  clearSummary: boolean
  clearRecentChunks: boolean
  onClearSummaryChange: (v: boolean) => void
  onClearRecentChunksChange: (v: boolean) => void
  onRunStage: (stage: ChapterStage) => void
  onRunFullPipeline: () => void
  onResetPipeline: () => void
  onPull: () => void
  pulling: boolean
  selected: ChapterStage | null
  onSelect: { canSelect: (stage: ChapterStage) => boolean; select: (stage: ChapterStage) => void }
  /** Something the user changed has made a later stage's output stale. */
  notices: { message: string; action: string; onAction: () => void }[]
  /** Alone on the page: it has the room to breathe, so it takes more of it. */
  wide: boolean
}

/**
 * The chapter's one next step, worked out from where the stages stand — so the
 * primary button always says what it will do, and the stops at each review
 * checkpoint read as "continue", not as something having gone wrong.
 */
function nextStep(chapter: Chapter | null, panelsCount: number, status: (s: ChapterStage) => string | undefined) {
  if (!chapter?.hasRawImage) {
    return chapter?.sourceUrl
      ? {
          label: 'Pull chapter image',
          icon: Download,
          hint: 'Downloads this chapter’s page from its source and stitches it into one image.',
          stage: 'pull' as const,
        }
      : {
          label: 'Pull chapter image',
          hint: 'This chapter has no source URL. Add it by URL from the series’ Chapters tab.',
          stage: null,
        }
  }
  if (panelsCount === 0) {
    return {
      label: 'Detect panels',
      icon: Scissors,
      hint: 'Cuts the page into panels, then stops so you can fix any box.',
      stage: 'chunk' as const,
    }
  }
  // A finished chapter is re-run on purpose, never nudged into it: every stage
  // after this costs model calls again.
  if (chapter.status === 'complete') {
    return { label: 'Run again from Cast ID', icon: RotateCw, hint: null, stage: 'castId' as const, quiet: true }
  }
  if (status('castId') !== 'done') {
    return {
      label: 'Identify cast',
      icon: ScanFace,
      hint: 'Matches faces to the cast, then stops so you can name the new ones.',
      stage: 'castId' as const,
    }
  }
  // An optional stage with no status is switched off for this series, not pending.
  const pending = STAGE_ORDER.find((s) => status(s) !== 'done' && (status(s) !== undefined || !OPTIONAL_STAGES.has(s)))
  if (pending) {
    return {
      label: `Continue to ${STAGE_INFO[pending].label}`,
      icon: ArrowRight,
      hint: 'Runs every remaining stage through to the video.',
      stage: 'continue' as const,
    }
  }
  return { label: 'Run again from Cast ID', icon: RotateCw, hint: null, stage: 'castId' as const, quiet: true }
}

export function PipelineSidebar({
  chapter,
  panelsCount,
  pipeline,
  clearSummary,
  clearRecentChunks,
  onClearSummaryChange,
  onClearRecentChunksChange,
  onRunStage,
  onRunFullPipeline,
  onResetPipeline,
  onPull,
  pulling,
  selected,
  onSelect,
  notices,
  wide,
}: PipelineSidebarProps) {
  const [confirmRechunk, setConfirmRechunk] = useState(false)
  const status = (s: ChapterStage) => pipeline.stages.find((x) => x.stage === s)?.status
  const step = nextStep(chapter, panelsCount, status)

  // Re-chunking deletes every panel, and with them any box corrected by hand.
  const runStage = (stage: ChapterStage) => {
    if (stage === 'chunk' && panelsCount > 0) setConfirmRechunk(true)
    else onRunStage(stage)
  }

  const runNext = () => {
    if (step.stage === 'continue') onRunFullPipeline()
    else if (step.stage === 'pull') onPull()
    else if (step.stage) onRunStage(step.stage)
  }
  const Icon = step.icon

  return (
    <aside
      className={cn(
        'my-auto h-fit custom-scrollbar flex shrink-0 flex-col gap-4 overflow-y-auto rounded-xl border bg-card p-4 transition-[width] duration-300 ease-out',
        wide ? 'w-[clamp(22rem,32vw,28rem)]' : 'w-[clamp(22rem,32vw,28rem)]',
      )}
    >
      <div>
        <h2 className="section-label mb-3">Pipeline</h2>
        <StageTimeline
          stages={pipeline.stages}
          running={pipeline.running}
          onRunStage={chapter?.hasRawImage ? runStage : undefined}
          selected={selected}
          onSelect={onSelect}
        />

        {/* Above the primary button: each is a re-run, and this column is the
            one thing on screen whichever view is open. */}
        {!pipeline.running &&
          notices.map((n) => (
            <div
              key={n.message}
              className="mb-2 space-y-2 rounded-lg bg-warning/8 p-2.5 text-[12px] font-medium text-warning animate-in fade-in slide-in-from-top-1 duration-300"
            >
              <p>{n.message}</p>
              <Button size="sm" variant="secondary" onClick={n.onAction}>
                {n.action}
              </Button>
            </div>
          ))}

        {pipeline.running ? (
          <Button
            variant="secondary"
            onClick={() => pipeline.cancel()}
            className="w-full text-destructive transition-[background-color,transform] active:scale-[0.98]"
          >
            <Square className="size-3 fill-current" /> Stop
          </Button>
        ) : (
          <>
            <Button
              onClick={runNext}
              className="w-full transition-[background-color,transform] active:scale-[0.98]"
              variant={'quiet' in step && step.quiet ? 'secondary' : 'default'}
              disabled={!step.stage || pulling}
            >
              {pulling ? <Loader2 className="animate-spin" /> : Icon && <Icon />}
              {pulling ? 'Pulling…' : step.label}
            </Button>
            {step.hint && <p className="mt-2 text-[12px] text-muted-foreground">{step.hint}</p>}
          </>
        )}
      </div>

      {panelsCount > 0 && (
        <details className="group rounded-lg border">
          <summary className="flex cursor-pointer list-none items-center justify-between rounded-lg px-3 py-2 text-[12px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
            Reset vision → video
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
          </summary>
          <div className="space-y-3 border-t px-3 py-3">
            <p className="text-[12px] text-muted-foreground">
              Clears faces, narration, audio and the video so they run again. Panels and their boxes are kept.
            </p>
            <label className="flex items-center gap-2">
              <Checkbox checked={clearSummary} onCheckedChange={(v) => onClearSummaryChange(v === true)} />
              Clear chapter summary
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={clearRecentChunks} onCheckedChange={(v) => onClearRecentChunksChange(v === true)} />
              Clear series narration tail
            </label>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="secondary" size="sm" className="w-full" disabled={pipeline.running}>
                  <RefreshCw className="size-3.5" /> Reset
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Reset vision → video?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Faces, narration, audio and the rendered video are cleared. Panels and their boxes are kept.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={onResetPipeline}>Reset</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </details>
      )}

      <AlertDialog open={confirmRechunk} onOpenChange={setConfirmRechunk}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Detect panels again?</AlertDialogTitle>
            <AlertDialogDescription>
              All {panelsCount} panels are replaced, including any box you corrected by hand, and everything after chunking has to run
              again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => onRunStage('chunk')}>Re-chunk</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  )
}
