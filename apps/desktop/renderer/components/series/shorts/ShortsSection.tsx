import { useEffect, useState } from 'react'
import { Skeleton } from '@/components/ui/empty-state'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { NewShortCard } from './NewShortCard'
import { ShortCard } from './ShortCard'

type Short = RouterOutputs['shorts']['list'][number]

/** The grid: the New short card first, then the shorts, newest first (the server's order). */
export function ShortsSection({
  slug,
  seriesTitle,
  shorts,
  loading,
  onChanged,
}: {
  slug: string
  seriesTitle: string
  shorts: Short[]
  loading: boolean
  onChanged: () => void | Promise<void>
}) {
  const [playing, setPlaying] = useState<number | null>(null)
  // A render runs in main with no push channel here, so poll while one is under way.
  const rendering = shorts.some((s) => s.status === 'rendering')
  useEffect(() => {
    if (!rendering) return
    const timer = setInterval(() => void onChanged(), 3000)
    return () => clearInterval(timer)
  }, [rendering, onChanged])

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3">
      <NewShortCard slug={slug} seriesTitle={seriesTitle} onChanged={onChanged} />
      {loading
        ? [0, 1].map((i) => <Skeleton key={i} className="aspect-9/16 max-h-[560px] rounded-xl" />)
        : shorts.map((s) => (
            <ShortCard key={s.id} short={s} playing={playing === s.id} onPlay={() => setPlaying(s.id)} onChanged={onChanged} />
          ))}
    </div>
  )
}
