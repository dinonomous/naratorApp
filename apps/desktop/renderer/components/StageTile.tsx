import { cn } from '@/lib/utils'
import { STAGE_INFO, type ChapterStage } from '@/lib/stages'

/** A stage's icon on its pastel tile; `muted` greys it out for a stage that hasn't run. */
export function StageTile({
  stage,
  size = 'md',
  muted = false,
  className,
}: {
  stage: ChapterStage
  size?: 'sm' | 'md'
  muted?: boolean
  className?: string
}) {
  const Icon = STAGE_INFO[stage].icon
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid shrink-0 place-items-center rounded-md',
        size === 'sm' ? 'size-5 [&>svg]:size-3' : 'size-6 [&>svg]:size-3.5',
        muted ? 'bg-fill text-faint' : `tile-${stage}`,
        className,
      )}
    >
      <Icon strokeWidth={2} />
    </span>
  )
}
