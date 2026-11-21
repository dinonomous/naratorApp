import { CircleAlert, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

/** A label (with its icon) and its control, so every row lines up on one edge. `error` replaces the hint. */
export function Field({
  icon: Icon,
  label,
  hint,
  error,
  children,
}: {
  icon: LucideIcon
  label: string
  hint?: string
  error?: string | null
  children: React.ReactNode
}) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 text-[13px]">
      <span className="flex h-8 items-center gap-2 text-muted-foreground">
        <Icon className="size-3.5 shrink-0" />
        {label}
      </span>
      <div className="min-w-0 space-y-1">
        {children}
        {error ? (
          <p className="flex items-center gap-1.5 text-[12px] text-destructive">
            <CircleAlert className="size-3.5 shrink-0" />
            {error}
          </p>
        ) : (
          hint && <p className="text-[12px] text-muted-foreground">{hint}</p>
        )}
      </div>
    </div>
  )
}

/** A slider with its value beside it; `slim` is the table-cell size. */
export function Range({
  label,
  value,
  range: [min, max],
  step,
  format,
  onChange,
  slim,
}: {
  label: string
  value: number
  range: readonly [number, number]
  step: number
  format: (v: number) => string
  onChange: (v: number) => void
  slim?: boolean
}) {
  return (
    <div className={cn('flex items-center', slim ? 'gap-2' : 'h-8 gap-3')}>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full min-w-0 cursor-pointer accent-primary disabled:cursor-not-allowed"
      />
      <span
        className={cn('shrink-0 text-right font-mono tabular-nums', slim ? 'w-11 text-[11px] text-muted-foreground' : 'w-12 text-[12px]')}
      >
        {format(value)}
      </span>
    </div>
  )
}
