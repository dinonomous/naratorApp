import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * The one pager in the app — range on the left, prev/page/next on the right.
 * Lifted out of the assets page when the activity feed and the chapter table
 * needed the same thing; `page` is 0-based, as every caller's state is.
 *
 * It renders nothing when everything fits on one page, so a caller can mount it
 * unconditionally under its list.
 */
export function Pager({
  page,
  pageSize,
  total,
  onPageChange,
  className,
}: {
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
  className?: string
}) {
  if (total <= pageSize) return null
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  return (
    <div className={cn('mt-3 flex items-center justify-between text-[12px] text-muted-foreground', className)}>
      <span className="tabular-nums">
        {page * pageSize + 1}–{Math.min(total, (page + 1) * pageSize)} of {total}
      </span>
      <div className="flex items-center gap-1">
        <Button
          size="sm"
          variant="secondary"
          disabled={page === 0}
          onClick={() => onPageChange(Math.max(0, page - 1))}
        >
          <ChevronLeft className="size-3.5" />
          Previous
        </Button>
        <span className="px-2 tabular-nums">
          {page + 1} / {pageCount}
        </span>
        <Button
          size="sm"
          variant="secondary"
          disabled={page + 1 >= pageCount}
          onClick={() => onPageChange(page + 1)}
        >
          Next
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
