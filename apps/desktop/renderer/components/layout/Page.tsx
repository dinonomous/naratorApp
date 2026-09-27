import Link from 'next/link'
import { useRouter } from 'next/router'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

export type Crumb = { label: string; href?: string }

/**
 * The one header every page uses. Fixed height rhythm (breadcrumb → title →
 * optional tab row) so switching pages doesn't shift the content start line.
 * Not sticky by itself — it sits above `PageBody`, which is the scroll
 * container, so the header stays put for free.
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
    <header className="shrink-0 border-b bg-background">
      <div className="px-6 pb-4 pt-5">
        {breadcrumbs && breadcrumbs.length > 0 && (
          <nav aria-label="Breadcrumb" className="mb-2 flex items-center gap-1 text-xs text-muted-foreground">
            {breadcrumbs.map((crumb, i) => (
              <span key={`${crumb.label}-${i}`} className="flex items-center gap-1">
                {i > 0 && <ChevronRight className="size-3" aria-hidden="true" />}
                {crumb.href ? (
                  <Link href={crumb.href} className="hover:text-foreground">
                    {crumb.label}
                  </Link>
                ) : (
                  <span>{crumb.label}</span>
                )}
              </span>
            ))}
          </nav>
        )}

        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold tracking-tight">{title}</h1>
            {description && (
              <p className="mt-1 text-sm text-muted-foreground">{description}</p>
            )}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      </div>

      {tabs && <div className="px-6">{tabs}</div>}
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
    <div className="flex-1 overflow-y-auto custom-scrollbar">
      <div className={cn('mx-auto px-6 py-6', maxWidth, className)}>{children}</div>
    </div>
  )
}

/**
 * Underline tab row backed by real routes rather than local state, so each
 * view is linkable, reloadable, and free to grow its own data fetching.
 */
export function PageTabs({ items }: { items: Array<{ href: string; label: string }> }) {
  const router = useRouter()

  return (
    <nav className="-mb-px flex gap-1 overflow-x-auto" aria-label="Section">
      {items.map((item) => {
        // Compare pathnames only — every series tab carries the same `?slug=`.
        const active = router.pathname === item.href.split('?')[0]
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'whitespace-nowrap border-b-2 px-3 py-2.5 text-sm outline-none',
              'focus-visible:ring-2 focus-visible:ring-ring',
              active
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground hover:text-foreground',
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
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="section-label">{title}</h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  )
}
