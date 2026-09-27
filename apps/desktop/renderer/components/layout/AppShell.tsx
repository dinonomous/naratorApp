import { Sidebar } from './Sidebar'

/**
 * Two-column app frame: a persistent nav rail and one scrollable content
 * column. The rail is outside the scroll container so it never moves, and the
 * content column owns its own overflow — pages that need their own internal
 * scrolling (the chapter workspace) get `h-full` to work against.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh overflow-hidden">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
    </div>
  )
}
