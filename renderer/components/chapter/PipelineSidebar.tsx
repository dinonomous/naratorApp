import { RefreshCw, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Separator } from '@/components/ui/separator'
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
import type { ChapterStage, usePipelineRun } from '@/hooks/usePipelineRun'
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
}: PipelineSidebarProps) {
  return (
    <aside className="w-[320px] shrink-0 space-y-4 overflow-y-scroll custom-scrollbar">
      <div>
        <h2 className="mb-3 section-label">Pipeline</h2>
        <StageTimeline
          stages={pipeline.stages}
          running={pipeline.running}
          onRunStage={pipeline.running ? undefined : onRunStage}
        />
      </div>

      <div className="flex gap-2">
        {pipeline.running ? (
          <Button variant="destructive" onClick={() => pipeline.cancel()} className="flex-1">
            <Square className="mr-2 h-4 w-4" /> Stop
          </Button>
        ) : (
          <Button onClick={onRunFullPipeline} className="flex-1" disabled={panelsCount === 0}>
            Run full pipeline
          </Button>
        )}
      </div>

      {panelsCount > 0 && (
        <>
          <Separator />
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Re-run vision/narration without re-chunking.
            </p>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={clearSummary} onCheckedChange={(v) => onClearSummaryChange(v === true)} />
              Clear chapter summary
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={clearRecentChunks}
                onCheckedChange={(v) => onClearRecentChunksChange(v === true)}
              />
              Clear series narration tail
            </label>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" size="sm" className="w-full">
                  <RefreshCw className="mr-2 h-4 w-4" /> Reset pipeline
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    Reset vision → video? Panels and chunk data are kept.
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    Checkpoint, narration, audio, and video outputs are cleared.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={onResetPipeline}>Reset</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </>
      )}

      {chapter?.summary && (
        <>
          <Separator />
          <div>
            <h2 className="mb-3 section-label">
              Summary
            </h2>
            <p className="rounded-md bg-muted p-3 text-sm text-muted-foreground">
              {chapter.summary}
            </p>
          </div>
        </>
      )}

      {chapter?.videoUrl && (
        <>
          <Separator />
          <div>
            <h2 className="mb-3 section-label">
              Recap video
            </h2>
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video src={chapter.videoUrl} controls className="w-full rounded-md" />
          </div>
        </>
      )}
    </aside>
  )
}
