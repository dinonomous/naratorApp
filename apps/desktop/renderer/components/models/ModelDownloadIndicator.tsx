import { AlertCircle, Download } from 'lucide-react'
import { useModelStatus } from '@/hooks/useModelStatus'
import { openModelDialog } from './dialogState'

/** Shows only while the rail is open: hovered, focused, or holding a menu open — same rule as NavUser. */
const RAIL_OPEN_ONLY =
  'opacity-0 transition-opacity duration-200 group-hover/side:opacity-100 group-focus-within/side:opacity-100 group-data-[menu-open]/side:opacity-100'

/** Sidebar rail entry above NavUser, visible only while a model download is in progress or failed. */
export function ModelDownloadIndicator() {
  const status = useModelStatus()
  if (status?.state !== 'downloading' && status?.state !== 'error') return null

  const failed = status.state === 'error'
  const label = failed ? 'Model download failed — click to retry' : 'Downloading models'

  return (
    <button
      type="button"
      aria-label={label}
      onClick={openModelDialog}
      className="flex h-8 w-full items-center gap-3 rounded-full px-2 text-[13px] text-sidebar-foreground outline-none transition-colors hover:bg-fill/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      {failed ? (
        <AlertCircle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
      ) : (
        <Download className="size-4 shrink-0" aria-hidden="true" />
      )}
      <span className={`truncate ${RAIL_OPEN_ONLY}`}>{label}</span>
    </button>
  )
}
