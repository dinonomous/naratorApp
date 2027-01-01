import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { Activity, BarChart3, Compass, FolderOpen, Library, MonitorPlay, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useActiveRuns } from '@/hooks/useActiveRuns'
import { useConnectorActive } from '@/hooks/useConnectorActive'
import { ModelDownloadIndicator } from '@/components/models/ModelDownloadIndicator'
import { BrandMark } from './BrandMark'
import { NavUser } from './NavUser'

type NavItem = {
  href: string
  label: string
  icon: LucideIcon
  /** Route prefixes that should also light this item up. */
  match: string[]
}

const PRIMARY: NavItem[] = [
  { href: '/home', label: 'Library', icon: Library, match: ['/home', '/library'] },
  { href: '/browse', label: 'Browse', icon: Compass, match: ['/browse'] },
  { href: '/assets', label: 'Assets', icon: FolderOpen, match: ['/assets'] },
  { href: '/activity', label: 'Activity', icon: Activity, match: ['/activity'] },
  { href: '/usage', label: 'Usage', icon: BarChart3, match: ['/usage'] },
]

/**
 * An icon rail that opens over the page on hover (or keyboard focus). The rail
 * keeps its 48px in the layout and the open panel floats above the content,
 * so expanding never reflows the page underneath.
 */
export function Sidebar() {
  const router = useRouter()
  // Mounted app-wide, so background work stays visible from any page.
  const { runs } = useActiveRuns()
  const youtubeActive = useConnectorActive()
  // The rail opens on hover and on KEYBOARD focus only: a mouse click leaves the
  // clicked link focused, and plain :focus-within would then pin the rail open
  // after the pointer left. The account menu is portaled outside <aside>, so it
  // needs this flag or the rail would collapse under its own menu.
  const [menuOpen, setMenuOpen] = useState(false)

  const isActive = (item: NavItem) => item.match.some((prefix) => router.pathname.startsWith(prefix))

  const renderItem = (item: NavItem) => {
    const Icon = item.icon
    const active = isActive(item)
    const count = item.href === '/activity' ? runs.length : 0

    return (
      <Link
        key={item.href}
        href={item.href}
        aria-label={item.label}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'relative flex h-8 items-center gap-3 rounded-full px-2 text-[13px] outline-none transition-colors',
          'focus-visible:ring-2 focus-visible:ring-ring/60',
          active ? 'bg-fill font-medium text-primary' : 'text-sidebar-foreground hover:bg-fill/60 hover:text-foreground',
        )}
      >
        <Icon className="size-4 shrink-0" strokeWidth={active ? 2.1 : 1.8} aria-hidden="true" />
        <span className="truncate opacity-0 transition-opacity duration-200 group-hover/side:opacity-100 group-has-[:focus-visible]/side:opacity-100 group-data-[menu-open]/side:opacity-100">
          {item.label}
        </span>

        {count > 0 && (
          <>
            <span
              className="absolute left-5.5 top-1.5 size-2 rounded-full bg-brand ring-2 ring-sidebar transition-opacity group-hover/side:opacity-0 group-has-[:focus-visible]/side:opacity-0 group-data-[menu-open]/side:opacity-0"
              aria-label={`${count} running`}
            />
            <span className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-semibold tabular-nums text-brand-foreground opacity-0 transition-opacity group-hover/side:opacity-100 group-has-[:focus-visible]/side:opacity-100 group-data-[menu-open]/side:opacity-100">
              {count}
            </span>
          </>
        )}
      </Link>
    )
  }

  return (
    <div className="relative w-12 shrink-0">
      <aside
        data-menu-open={menuOpen || undefined}
        className="group/side absolute inset-y-0 left-0 z-40 flex w-12 flex-col overflow-hidden rounded-2xl bg-sidebar transition-[width,box-shadow] duration-200 ease-out hover:w-52 hover:shadow-xl hover:ring-1 hover:ring-border has-[:focus-visible]:w-52 has-[:focus-visible]:shadow-xl has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-border data-[menu-open]:w-52 data-[menu-open]:shadow-xl data-[menu-open]:ring-1 data-[menu-open]:ring-border"
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 px-3">
          <BrandMark className="size-6 shrink-0" />
          <span className="title-serif whitespace-nowrap text-[17px] opacity-0 transition-opacity duration-200 group-hover/side:opacity-100 group-has-[:focus-visible]/side:opacity-100 group-data-[menu-open]/side:opacity-100">
            Narator
          </span>
        </div>

        <nav className="flex flex-1 flex-col gap-0.5 whitespace-nowrap px-2 pt-1" aria-label="Main">
          {PRIMARY.map(renderItem)}
        </nav>

        <div className="whitespace-nowrap p-2">
          {youtubeActive && (
            <div className="mb-1">{renderItem({ href: '/youtube', label: 'YouTube', icon: MonitorPlay, match: ['/youtube'] })}</div>
          )}
          <ModelDownloadIndicator />
          <NavUser onOpenChange={setMenuOpen} />
        </div>
      </aside>
    </div>
  )
}
