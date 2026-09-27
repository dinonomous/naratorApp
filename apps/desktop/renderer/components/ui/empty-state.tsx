import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * The "nothing here yet" block. Says what is missing and, where there is one,
 * offers the action that fills it. Screentone behind it: an empty slot still
 * reads as part of a printed page, not as a loading glitch.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon
  title: string
  description?: React.ReactNode
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'screentone flex flex-col items-center justify-center rounded-xl border px-6 py-10 text-center',
        className,
      )}
    >
      {Icon && (
        <span className="mb-3 grid size-9 place-items-center rounded-full border bg-card text-muted-foreground">
          <Icon className="size-4" aria-hidden="true" />
        </span>
      )}
      <p className="title-serif text-[16px]">{title}</p>
      {description && <p className="mt-1 max-w-sm text-[12px] leading-relaxed text-muted-foreground">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('animate-pulse rounded-lg bg-fill', className)} />
}

/**
 * The outline of what is about to appear, not a spinner: the page keeps its
 * shape while it loads, so nothing jumps when the data lands.
 */
export function LoadingState({
  shape = 'rows',
  count,
  className,
}: {
  shape?: 'rows' | 'cards' | 'covers' | 'wide'
  count?: number
  className?: string
}) {
  const n = count ?? { rows: 8, cards: 6, covers: 12, wide: 4 }[shape]
  const items = Array.from({ length: n }, (_, i) => i)
  return (
    <div role="status" aria-label="Loading" className={className}>
      {shape === 'rows' && (
        <div className="space-y-1.5">
          {items.map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      )}
      {shape === 'cards' && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((i) => (
            <Skeleton key={i} className="h-36 rounded-xl" />
          ))}
        </div>
      )}
      {shape === 'covers' && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
          {items.map((i) => (
            <Skeleton key={i} className="aspect-[3/4] rounded-xl" />
          ))}
        </div>
      )}
      {shape === 'wide' && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {items.map((i) => (
            <Skeleton key={i} className="aspect-video rounded-xl" />
          ))}
        </div>
      )}
    </div>
  )
}
