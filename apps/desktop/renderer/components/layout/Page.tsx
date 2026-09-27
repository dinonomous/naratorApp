import Link from 'next/link'
import { useRouter } from 'next/router'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

export type Crumb = { label: string; href?: string }

/**
 * The one header every page uses: breadcrumb, serif title with its actions on
 * the same row, an optional one-line description, and an optional pill tab
 * row. It sits above `PageBody`, which is the scroll container, so it stays
 * put for free.
 */
export function PageHeader({
  title,
  description,
  breadcrumbs,
  actions,
  tabs,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  breadcrumbs?: Crumb[]
  actions?: React.ReactNode
  tabs?: React.ReactNode
}) {
  return (
    <header className="shrink-0 border-b px-5 pt-3.5">
      {breadcrumbs && breadcrumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="mb-1 flex items-center gap-1 text-[12px] text-muted-foreground">
          {breadcrumbs.map((crumb, i) => (
            <span key={`${crumb.label}-${i}`} className="flex min-w-0 items-center gap-1">
              {i > 0 && <ChevronRight className="size-3 shrink-0" aria-hidden="true" />}
              {crumb.href ? (
                <Link href={crumb.href} className="truncate hover:text-foreground">
                  {crumb.label}
                </Link>
              ) : (
                <span className="truncate">{crumb.label}</span>
              )}
            </span>
          ))}
        </nav>
      )}

      <div className="flex min-h-8 items-center justify-between gap-4">
        <h1 className="title-serif min-w-0 truncate text-[20px] leading-tight">{title}</h1>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {description && <p className="mt-0.5 text-[12px] text-muted-foreground">{description}</p>}

      <div className={tabs ? 'mt-3 pb-2.5' : 'pb-3.5'}>{tabs}</div>
    </header>
  )
}

/** Scroll container for page content. Everything below the header lives here. */
export function PageBody({
  children,
  className,
  width = 'default',
}: {
  children: React.ReactNode
  className?: string
  /** `wide` for grids and tables, `narrow` for form-heavy pages. */
  width?: 'default' | 'wide' | 'narrow'
}) {
  const maxWidth = {
    narrow: 'max-w-3xl',
    default: 'max-w-5xl',
    wide: 'max-w-7xl',
  }[width]

  return (
    <div className="custom-scrollbar flex-1 overflow-y-auto">
      <div className={cn('mx-auto px-5 py-5', maxWidth, className)}>{children}</div>
    </div>
  )
}

/**
 * Pill tab row backed by real routes rather than local state, so each view is
 * linkable, reloadable, and free to grow its own data fetching.
 */
export function PageTabs({ items }: { items: Array<{ href: string; label: string }> }) {
  const router = useRouter()

  return (
    <nav className="flex gap-1 overflow-x-auto" aria-label="Section">
      {items.map((item) => {
        // Compare pathnames only — every series tab carries the same `?slug=`.
        const active = router.pathname === item.href.split('?')[0]
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex h-7 items-center whitespace-nowrap rounded-full px-3 text-[13px] outline-none transition-colors',
              'focus-visible:ring-2 focus-visible:ring-ring/60',
              active ? 'bg-fill font-medium text-primary' : 'text-muted-foreground hover:bg-fill/60 hover:text-foreground',
            )}
          >
            {item.label}
          </Link>
        )
      })}
    </nav>
  )
}

/** Consistent heading above a group of cards or a list. */
export function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold text-primary">{title}</h2>
          {description && <p className="mt-0.5 text-[12px] text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  )
}
