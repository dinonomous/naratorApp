import { cn } from '@/lib/utils'

/** A single labelled number. Grid these for a page's at-a-glance row. */
export function Stat({
  label,
  value,
  hint,
  className,
}: {
  label: string
  value: React.ReactNode
  hint?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn('rounded-lg border bg-card px-4 py-3', className)}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold leading-none">{value}</p>
      {/* A div, not a <p>: callers pass block content here (e.g. ProgressBar). */}
      {hint && <div className="mt-1.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  )
}

/**
 * Thin completion bar. Used for chapter progress on the library grid and the
 * series overview — no label of its own, the surrounding Stat carries it.
 */
export function ProgressBar({
  value,
  total,
  className,
}: {
  value: number
  total: number
  className?: string
}) {
  const percent = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0
  return (
    <div
      className={cn('h-1 w-full overflow-hidden rounded-full bg-muted', className)}
      role="progressbar"
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={total}
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
    </div>
  )
}
