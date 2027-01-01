import { useAppNavigation } from '@/hooks/useAppNavigation'
import { Sidebar } from './Sidebar'

/**
 * The app as a comic page: the nav and the page are two sheets on the table,
 * and the table showing between them is the gutter. The page sheet owns its
 * own overflow, so pages that scroll internally (the chapter workspace) get
 * a fixed height to work against.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  useAppNavigation()
  return (
    <div className="flex h-dvh gap-1.5 overflow-hidden bg-table p-1.5">
      <Sidebar />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-background">{children}</main>
    </div>
  )
}
