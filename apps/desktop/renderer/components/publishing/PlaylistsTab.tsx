import { Info, ListVideo, X } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/components/ui/empty-state'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Playlist = RouterOutputs['publish']['overview']['playlists'][number]
type Link = RouterOutputs['publish']['overview']['links'][number]
type SeriesOption = RouterOutputs['publish']['overview']['series'][number]

/**
 * Playlists are destinations, not a rename of the series: the playlist keeps
 * its YouTube title, a series keeps its own, and a many-to-many link connects
 * them. Unlinking never touches YouTube.
 */
export function PlaylistsTab({
  connectionId,
  playlists,
  links,
  series,
  onChanged,
}: {
  connectionId: number
  playlists: Playlist[]
  links: Link[]
  series: SeriesOption[]
  onChanged: () => Promise<void>
}) {
  const link = async (seriesSlug: string, playlistId: string) => {
    try {
      await getTrpc().publish.linkPlaylist.mutate({ seriesSlug, connectionId, playlistId })
      toast.success('Series linked')
      await onChanged()
    } catch (err) {
      reportError('Link playlist to series', err)
    }
  }

  const unlink = async (seriesSlug: string, playlistId: string) => {
    try {
      await getTrpc().publish.unlinkPlaylist.mutate({ seriesSlug, connectionId, playlistId })
      toast.success('Series unlinked')
      await onChanged()
    } catch (err) {
      reportError('Unlink playlist from series', err)
    }
  }

  if (playlists.length === 0) {
    return (
      <EmptyState
        icon={ListVideo}
        title="No playlists cached yet"
        description="Use Refresh above to fetch this channel's playlists. Once they're here you can link each one to the series it belongs to."
      />
    )
  }

  return (
    <div className="space-y-4">
      <p className="flex items-start gap-2 rounded-xl border bg-card px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0 text-brand" />
        <span>
          Playlist names stay exactly as they are on YouTube — linking never renames either side. One series can link several playlists and
          one playlist can collect several series; new uploads preselect the linked playlists in the composer.
        </span>
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        {playlists.map((playlist) => {
          const linked = links.filter((l) => l.playlistId === playlist.id)
          const unlinkedSeries = series.filter((s) => !linked.some((l) => l.seriesSlug === s.slug))
          return (
            <div key={playlist.id} className="flex flex-col rounded-xl border bg-card p-4">
              <div className="flex items-start gap-3">
                <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand/12 text-brand">
                  <ListVideo className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[13px] leading-snug font-semibold text-primary" title={playlist.title}>
                    {playlist.title || playlist.id}
                  </p>
                  {playlist.description && (
                    <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{playlist.description}</p>
                  )}
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {playlist.privacyStatus && (
                  <Badge variant={playlist.privacyStatus === 'public' ? 'success' : 'secondary'}>{playlist.privacyStatus}</Badge>
                )}
                {typeof playlist.itemCount === 'number' && (
                  <Badge variant="secondary">
                    {playlist.itemCount} video{playlist.itemCount === 1 ? '' : 's'}
                  </Badge>
                )}
              </div>

              <div className="mt-3 space-y-2 border-t pt-3">
                <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Linked series</p>
                {linked.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Not linked yet — attach the series this playlist belongs to.</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {linked.map((l) => (
                      <span
                        key={l.seriesSlug}
                        className="inline-flex items-center gap-1 rounded-full bg-fill py-1 pr-1 pl-2.5 text-xs font-medium text-secondary-foreground"
                      >
                        {l.seriesTitle}
                        <button
                          type="button"
                          aria-label={`Unlink ${l.seriesTitle}`}
                          title="Unlink series"
                          className="rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-fill-hover hover:text-foreground"
                          onClick={() => void unlink(l.seriesSlug, playlist.id)}
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {unlinkedSeries.length > 0 && (
                  <Select value="" onValueChange={(slug) => void link(slug, playlist.id)}>
                    <SelectTrigger className="h-8 w-full text-xs" aria-label={`Link a series to ${playlist.title}`}>
                      <SelectValue placeholder="Link a series…" />
                    </SelectTrigger>
                    <SelectContent>
                      {unlinkedSeries.map((s) => (
                        <SelectItem key={s.slug} value={s.slug}>
                          {s.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
