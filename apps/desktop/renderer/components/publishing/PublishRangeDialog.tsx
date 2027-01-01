import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { ComposerDialog } from './ComposerDialog'

type Overview = RouterOutputs['publish']['overview']
type Source = RouterOutputs['publish']['sources'][number]
type Playlist = Overview['playlists'][number]

/**
 * The "Upload" action on a range card: opens the same publish composer,
 * locked to that range, prefilled from the series defaults and linked
 * playlists (falling back to a plain channel upload when none are linked).
 * Syncs stale cached playlists first so the linked playlist can be preselected.
 */
export function PublishRangeDialog({
  open,
  onOpenChange,
  rangeId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  rangeId: number
}) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [connectionId, setConnectionId] = useState<number | null>(null)
  const [source, setSource] = useState<Source | null>(null)
  const [playlists, setPlaylists] = useState<Playlist[]>([])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setConnectionId(null)
    setSource(null)
    void (async () => {
      try {
        let overview = await getTrpc().publish.overview.query()
        const active = overview.connections.find((c) => c.status === 'active')
        if (!active) throw new Error('Connect or reconnect YouTube in Settings → Connectors first.')
        if (overview.needsSync) {
          await getTrpc().publish.sync.mutate({ connectionId: active.id })
          overview = await getTrpc().publish.overview.query({ connectionId: active.id })
        }
        const list = await getTrpc().publish.sources.query({ connectionId: active.id })
        const found = list.find((s) => s.kind === 'range' && s.sourceId === String(rangeId))
        if (!found) throw new Error('This range has no rendered video yet — render it first.')
        if (cancelled) return
        setConnectionId(active.id)
        setPlaylists(overview.playlists)
        setSource(found)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, rangeId])

  if (!open) return null
  if (connectionId !== null && source) {
    return (
      <ComposerDialog
        open
        onOpenChange={onOpenChange}
        connectionId={connectionId}
        sources={[source]}
        playlists={playlists}
        job={null}
        initialSourceKey={source.key}
        onSaved={async () => {}}
      />
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Upload range to YouTube</DialogTitle>
          <DialogDescription>{loading ? 'Preparing your upload…' : 'Cannot start the upload.'}</DialogDescription>
        </DialogHeader>
        <div className="flex items-start gap-2 text-xs">
          {loading ? (
            <span className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading the channel and linked playlists…
            </span>
          ) : (
            <span className="text-destructive" role="alert">
              {error}
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
