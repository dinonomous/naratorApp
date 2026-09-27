import { Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import type { ChapterState } from '@/lib/stages'

/** A chapter's status as one coloured pill in plain words. */
export function ChapterStateBadge({ state }: { state: ChapterState }) {
  return (
    <Badge variant={state.tone}>
      {state.running && <Loader2 className="animate-spin" />}
      {state.label}
    </Badge>
  )
}
