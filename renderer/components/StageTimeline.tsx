import React from 'react'
import { Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { ChapterStage, StageState } from '@/hooks/usePipelineRun'

const STAGE_LABELS: Record<ChapterStage, string> = {
  chunk: 'Chunk',
  castId: 'Cast ID',
  vision: 'Vision',
  narration: 'Narration',
  // castEnroll: 'Cast Enroll',
  // music: 'Music',
  tts: 'TTS',
  video: 'Video',
}

export function StageTimeline({
  stages,
  onRunStage,
  running,
}: {
  stages: StageState[]
  onRunStage?: (stage: ChapterStage) => void
  running?: boolean
}) {
  return (
    <div className="flex flex-col gap-2">
      {stages.map((s) => {
        const isRunning = s.status === 'running'
        const hasProgress = isRunning && s.total !== undefined && s.total > 0
        const percent = hasProgress
          ? Math.min(100, Math.round(((s.current ?? 0) / s.total!) * 100))
          : 0

        return (
          <div
            key={s.stage}
            className={cn(
              'flex flex-col gap-2 rounded-md border px-3 py-2 transition-all',
              isRunning && 'border-amber-500/40 bg-amber-500/5',
            )}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <StatusBadge stageState={s} />
                <span className="text-sm font-medium">{STAGE_LABELS[s.stage]}</span>
              </div>
              {onRunStage && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={running}
                  onClick={() => onRunStage(s.stage)}
                >
                  {s.stage === 'chunk' ? 'Re-chunk' : 'Run from here'}
                </Button>
              )}
            </div>

            {/* Stage progress bar when active */}
            {isRunning && (
              <div className="space-y-1 pt-0.5">
                <div className="flex justify-between text-[11px] font-medium text-muted-foreground">
                  <span>Progress</span>
                  <span>
                    {s.stage === 'chunk'
                      ? `${percent}% scanned`
                      : `${s.current ?? 0} / ${s.total ?? '?'} panels (${percent}%)`}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-amber-500 transition-all duration-300"
                    style={{ width: `${percent}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function StatusBadge({ stageState }: { stageState: StageState }) {
  const { status, current, total } = stageState

  switch (status) {
    case 'done':
      return <Badge variant="success">Done</Badge>
    case 'running':
      return (
        <Badge variant="warning" className={cn('gap-1')}>
          <Loader2 className="h-3 w-3 animate-spin" />
          Running {current !== undefined && total ? `(${current}/${total})` : ''}
        </Badge>
      )
    case 'failed':
      return <Badge variant="destructive">Failed</Badge>
    case 'cancelled':
      return <Badge variant="secondary">Cancelled</Badge>
    default:
      return <Badge variant="secondary">Pending</Badge>
  }
}
