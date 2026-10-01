import { useState } from 'react'
import { Skeleton } from '@/components/ui/empty-state'
import { useThumbnailProgress } from '@/hooks/useThumbnailProgress'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { NewRangeCard } from './NewRangeCard'
import { RangeCard } from './RangeCard'

type Chapter = RouterOutputs['chapters']['list'][number]
type ChapterRange = RouterOutputs['chapterRanges']['list'][number]

type ChapterRangesSectionProps = {
  ranges: ChapterRange[]
  chapters: Chapter[]
  loading: boolean
  seriesSlug: string
  hasEndCredits: boolean
  onChanged: () => void | Promise<void>
}

/**
 * Groups a series' already-rendered chapters into their own upload-length
 * video — "Chapters 7-12" as one unit, separate from the per-chapter video
 * and the series' single all-chapters full recap. Only chapters with a
 * rendered video can be picked: a range concats existing chapter videos, it
 * doesn't render from panels itself.
 */
export function ChapterRangesSection({
  ranges,
  chapters,
  loading,
  seriesSlug,
  hasEndCredits,
  onChanged,
}: ChapterRangesSectionProps) {
  const thumbProgress = useThumbnailProgress()
  const [playing, setPlaying] = useState<number | null>(null)
  // Newest first: a range just created lands next to the form that made it.
  const ordered = [...ranges].sort((a, b) => b.id - a.id)

  return (
    <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
      <NewRangeCard chapters={chapters} seriesSlug={seriesSlug} onChanged={onChanged} />
      {loading
        ? [0, 1].map((i) => <Skeleton key={i} className="aspect-4/3 rounded-xl" />)
        : ordered.map((r) => (
            <RangeCard
              key={r.id}
              r={r}
              hasEndCredits={hasEndCredits}
              playing={playing === r.id}
              onPlay={() => setPlaying(r.id)}
              thumbProgress={thumbProgress}
              onChanged={onChanged}
            />
          ))}
    </div>
  )
}
