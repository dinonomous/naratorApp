import Link from 'next/link'
import { ArrowLeft, ChevronLeft, ChevronRight, Clapperboard } from 'lucide-react'
import { ChapterStateBadge } from '@/components/ChapterStateBadge'
import { Button } from '@/components/ui/button'
import type { ChapterState } from '@/lib/stages'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Chapter = RouterOutputs['chapters']['getByNumber']

/**
 * Compact workspace header. Deliberately not `PageHeader` — the workspace is a
 * multi-pane tool, and the extra vertical rhythm the standard header adds is
 * height the panes need.
 */
export function ChapterHeader({
  slug,
  seriesTitle,
  chapterNumber,
  chapter,
  state,
  hasPrev,
  hasNext,
}: {
  slug: string
  seriesTitle: string
  chapterNumber: number
  chapter: Chapter | null
  state: ChapterState
  hasPrev: boolean
  hasNext: boolean
}) {
  const chapterHref = (n: number) => `/library/chapter?slug=${encodeURIComponent(slug)}&chapter=${n}`

  return (
    <div className="flex h-12 shrink-0 items-center gap-2.5 border-b px-4">
      <Link
        href={`/library/series/chapters?slug=${encodeURIComponent(slug)}`}
        className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4 shrink-0" />
        <span className="max-w-[18rem] truncate">{seriesTitle}</span>
      </Link>
      <span className="text-faint">/</span>
      <h1 className="title-serif shrink-0 text-[18px]">Chapter {chapterNumber}</h1>

      <ChapterStateBadge state={state} />
      {chapter && chapter.panelCount > 0 && (
        <span className="text-[12px] text-muted-foreground">{chapter.panelCount} panels</span>
      )}

      <div className="ml-auto flex items-center gap-1">
        {chapter && chapter.panelCount > 0 && (
          <Button variant="secondary" size="sm" asChild>
            <Link href={`/library/editor?slug=${encodeURIComponent(slug)}&chapter=${chapterNumber}`}>
              <Clapperboard />
              Edit video
            </Link>
          </Button>
        )}
        <Button variant="ghost" size="icon" className="size-7" asChild={hasPrev} disabled={!hasPrev} aria-label="Previous chapter">
          {hasPrev ? (
            <Link href={chapterHref(chapterNumber - 1)}>
              <ChevronLeft />
            </Link>
          ) : (
            <ChevronLeft />
          )}
        </Button>
        <Button variant="ghost" size="icon" className="size-7" asChild={hasNext} disabled={!hasNext} aria-label="Next chapter">
          {hasNext ? (
            <Link href={chapterHref(chapterNumber + 1)}>
              <ChevronRight />
            </Link>
          ) : (
            <ChevronRight />
          )}
        </Button>
      </div>
    </div>
  )
}
