import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

/** A pill row of mutually exclusive choices (a radio group), e.g. the theme, or where a series' voice comes from. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: T
  options: readonly { id: T; label: string; icon?: LucideIcon }[]
  onChange: (id: T) => void
  disabled?: boolean
}) {
  return (
    <div className="flex w-fit gap-0.5 rounded-full bg-fill p-0.5" role="radiogroup" aria-label={label}>
      {options.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          disabled={disabled}
          onClick={() => onChange(id)}
          className={cn(
            'flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-50',
            value === id ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {Icon && <Icon className="size-3.5" />}
          {label}
        </button>
      ))}
    </div>
  )
}
