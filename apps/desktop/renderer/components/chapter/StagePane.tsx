import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StageTile } from '@/components/StageTile'
import { STAGE_INFO, type ChapterStage } from '@/lib/stages'

/**
 * The sheet a stage's view sits on, left of the pipeline: the stage's tile and
 * name, that view's own controls, and a close that hands the page back to the
 * pipeline alone. The body fills the rest and owns its scrolling.
 */
export function StagePane({
  stage,
  toolbar,
  onClose,
  children,
}: {
  stage: ChapterStage
  toolbar?: React.ReactNode
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <section className="flex h-full min-w-0 flex-col overflow-hidden rounded-xl border bg-card">
      <div className="flex h-10 shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap border-b px-3">
        <StageTile stage={stage} size="sm" />
        <h2 className="mr-2 text-[13px] font-medium text-primary">{STAGE_INFO[stage].label}</h2>
        <div className="flex min-w-0 flex-1 items-center gap-1">{toolbar}</div>
        <Button variant="ghost" size="icon" className="size-7" onClick={onClose} aria-label="Close">
          <X />
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  )
}
