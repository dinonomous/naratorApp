import Link from 'next/link'
import { ArrowLeft, ArrowRight, Clapperboard } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Chapter = RouterOutputs['chapters']['getByNumber']

function statusVariant(status: string): 'success' | 'secondary' | 'warning' {
  if (status === 'complete') return 'success'
  if (status === 'pending' || status === 'chunked') return 'secondary'
  return 'warning'
}

/**
 * Compact workspace header. Deliberately not `PageHeader` — the workspace is a
 * three-pane tool, and the extra vertical rhythm the standard header adds is
 * height the panes need.
 */
export function ChapterHeader({
  slug,
  chapterNumber,
  chapter,
  hasPrev,
  hasNext,
}: {
  slug: string
  chapterNumber: number
  chapter: Chapter | null
  hasPrev: boolean
  hasNext: boolean
}) {
  const chapterHref = (n: number) =>
    `/library/chapter?slug=${encodeURIComponent(slug)}&chapter=${n}`

  return (
    <div className="flex shrink-0 items-center gap-3 border-b px-4 py-2.5">
      <Link
        href={`/library/series/chapters?slug=${encodeURIComponent(slug)}`}
        className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        <span className="max-w-[16rem] truncate">{slug}</span>
      </Link>

      <span className="text-muted-foreground">/</span>

      <h1 className="font-semibold">Chapter {chapterNumber}</h1>

      {chapter && <Badge variant={statusVariant(chapter.status)}>{chapter.status}</Badge>}
      <span className="text-xs text-muted-foreground">{chapter?.panelCount ?? 0} panels</span>

      <div className="ml-auto flex items-center gap-1">
        <Button variant="outline" size="sm" asChild>
          <Link href={`/library/editor?slug=${encodeURIComponent(slug)}&chapter=${chapterNumber}`}>
            <Clapperboard className="size-4" />
            Editor
          </Link>
        </Button>
        <Button variant="ghost" size="icon" asChild={hasPrev} disabled={!hasPrev} aria-label="Previous chapter">
          {hasPrev ? (
            <Link href={chapterHref(chapterNumber - 1)}>
              <ArrowLeft className="size-4" />
            </Link>
          ) : (
            <ArrowLeft className="size-4" />
          )}
        </Button>
        <Button variant="ghost" size="icon" asChild={hasNext} disabled={!hasNext} aria-label="Next chapter">
          {hasNext ? (
            <Link href={chapterHref(chapterNumber + 1)}>
              <ArrowRight className="size-4" />
            </Link>
          ) : (
            <ArrowRight className="size-4" />
          )}
        </Button>
      </div>
    </div>
  )
}
