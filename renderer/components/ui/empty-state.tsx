import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * The "nothing here yet" block. Every list in the app used a bare
 * `<p className="text-sm text-muted-foreground">No X yet.</p>`, which reads as
 * a loading glitch rather than a state. This always says what is missing and,
 * where there is one, offers the action that fills it.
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
        'flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-12 text-center',
        className,
      )}
    >
      {Icon && <Icon className="mb-3 size-6 text-muted-foreground" aria-hidden="true" />}
      <p className="text-sm font-medium">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
