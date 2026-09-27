import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import {
  Activity,
  Clapperboard,
  Compass,
  FolderOpen,
  Library,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useActiveRuns } from '@/hooks/useActiveRuns'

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
]

const SECONDARY: NavItem[] = [
  { href: '/settings', label: 'Settings', icon: Settings, match: ['/settings'] },
]

const COLLAPSE_KEY = 'narator.sidebar.collapsed'

export function Sidebar() {
  const router = useRouter()
  const [collapsed, setCollapsed] = useState(false)
  // Mounted app-wide, so background work stays visible from any page — the
  // reason a run "disappearing" was only ever a UI illusion.
  const { runs } = useActiveRuns()

  // Read after mount, not during render: Next static-exports these pages, so
  // the prerendered HTML has no localStorage and reading it inline would
  // hydrate-mismatch.
  useEffect(() => {
    setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === '1')
  }, [])

  const toggle = () => {
    setCollapsed((prev) => {
      window.localStorage.setItem(COLLAPSE_KEY, prev ? '0' : '1')
      return !prev
    })
  }

  const isActive = (item: NavItem) => item.match.some((prefix) => router.pathname.startsWith(prefix))

  const renderItem = (item: NavItem) => {
    const Icon = item.icon
    const active = isActive(item)
    // Only Activity carries the live count; every other item renders unchanged.
    const count = item.href === '/activity' ? runs.length : 0

    return (
      <Link
        key={item.href}
        href={item.href}
        title={collapsed ? item.label : undefined}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'relative flex items-center gap-3 rounded-md px-2.5 py-2 text-sm outline-none',
          'focus-visible:ring-2 focus-visible:ring-ring',
          collapsed && 'justify-center px-0',
          active
            ? 'bg-accent text-foreground'
            : 'text-sidebar-foreground hover:bg-accent/50 hover:text-foreground',
        )}
      >
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {!collapsed && <span className="truncate">{item.label}</span>}

        {count > 0 &&
          (collapsed ? (
            <span
              className="absolute right-1.5 top-1.5 size-2 rounded-full bg-amber-500"
              aria-label={`${count} running`}
            />
          ) : (
            <span className="ml-auto flex min-w-5 items-center justify-center rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-amber-500">
              {count}
            </span>
          ))}
      </Link>
    )
  }

  return (
    <aside
      className={cn(
        'flex h-full shrink-0 flex-col border-r bg-sidebar',
        collapsed ? 'w-14' : 'w-56',
      )}
    >
      <div
        className={cn(
          'flex h-14 items-center gap-2 border-b px-3',
          collapsed && 'justify-center px-0',
        )}
      >
        <Clapperboard className="size-5 shrink-0 text-primary" aria-hidden="true" />
        {!collapsed && <span className="font-semibold tracking-tight">naratorApp</span>}
      </div>

      <nav className="flex flex-1 flex-col gap-1 p-2" aria-label="Main">
        {PRIMARY.map(renderItem)}
      </nav>

      <div className="flex flex-col gap-1 border-t p-2">
        {SECONDARY.map(renderItem)}
        <button
          type="button"
          onClick={toggle}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={cn(
            'flex items-center gap-3 rounded-md px-2.5 py-2 text-sm text-sidebar-foreground',
            'outline-none hover:bg-accent/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
            collapsed && 'justify-center px-0',
          )}
        >
          {collapsed ? (
            <PanelLeftOpen className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <PanelLeftClose className="size-4 shrink-0" aria-hidden="true" />
          )}
          {!collapsed && <span>Collapse</span>}
        </button>
      </div>
    </aside>
  )
}
