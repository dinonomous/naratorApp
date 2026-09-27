import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, ChevronDown, Loader2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { getTrpc } from '@/lib/trpc'

/**
 * Registry health, and the one-click repair for the mess the old
 * name-is-identity enrolment left behind.
 *
 * This exists because there was no way to see or undo any of it: `NPC`,
 * `Older man` and friends were enrolled as characters, competed for every
 * face, and taught the naming model that a descriptor is an acceptable answer
 * — with no screen anywhere that showed they were there or let them go.
 */
export function RegistryHealthCard({
  seriesSlug,
  onChanged,
}: {
  seriesSlug: string
  onChanged: () => void | Promise<void>
}) {
  const [stats, setStats] = useState<{
    total: number
    inGallery: number
    descriptors: number
    unnamedFaces: number
  } | null>(null)
  const [candidates, setCandidates] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const trpc = getTrpc()
      const [s, c] = await Promise.all([
        trpc.characters.registryStats.query(seriesSlug),
        trpc.characters.descriptorCandidates.query(seriesSlug),
      ])
      setStats(s)
      setCandidates(c.removed)
    } catch (err) {
      toast.error('Failed to load registry health', { description: String(err) })
    }
  }, [seriesSlug])

  useEffect(() => {
    void load()
  }, [load])

  const purge = async () => {
    setBusy(true)
    try {
      const res = await getTrpc().characters.purgeDescriptors.mutate({ seriesSlug, confirm: true })
      await load()
      await onChanged()
      toast.success(`Removed ${res.removed.length} entries`, {
        description: `${res.facesCleared} faces returned to unnamed — the next Cast Enroll run will re-decide them.`,
      })
    } catch (err) {
      toast.error('Purge failed', { description: String(err) })
    } finally {
      setBusy(false)
    }
  }

  const refreshEmbeddings = async () => {
    setBusy(true)
    try {
      const res = await getTrpc().characters.refreshEmbeddings.mutate(seriesSlug)
      await load()
      await onChanged()
      toast.success(`Embedded ${res.embedded}, ${res.centroids} centroids rebuilt`)
    } catch (err) {
      toast.error('Refresh failed', { description: String(err) })
    } finally {
      setBusy(false)
    }
  }

  const flagged = stats ? stats.descriptors : 0

  return (
    <div className="space-y-2">
      {stats && stats.inGallery < 2 && (
        <p className="rounded-lg bg-warning/8 px-3 py-2 text-[12px] text-warning">
          Fewer than two characters have a face vector, so identification is switched off — a match
          needs a runner-up to measure against. Add references, then rebuild face vectors.
        </p>
      )}

      {/* One line at a glance; the repairs sit behind it, since they are rare. */}
      <details className="group rounded-xl border bg-card">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
          <ShieldCheck className="size-4 shrink-0" />
          {stats ? (
            <span className="min-w-0 truncate">
              <b className="font-semibold text-primary">{stats.total}</b> characters ·{' '}
              <b className="font-semibold text-primary">{stats.inGallery}</b> matchable ·{' '}
              <b className={flagged > 0 ? 'font-semibold text-warning' : 'font-semibold text-primary'}>{flagged}</b>{' '}
              {flagged === 1 ? 'looks' : 'look'} like a description ·{' '}
              <b className="font-semibold text-primary">{stats.unnamedFaces}</b> unnamed faces
            </span>
          ) : (
            <span>Registry health</span>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            Registry
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
          </span>
        </summary>

        <div className="space-y-3 border-t px-3.5 py-3">
          <p className="text-[12px] text-muted-foreground">
            Only characters with a usable face vector are matched against. Entries that are descriptions
            rather than people compete for faces and teach the namer to invent more.
          </p>

          {candidates.length > 0 && (
            <div className="space-y-2">
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-primary">
                <AlertTriangle className="size-3.5 text-warning" />
                {candidates.length} {candidates.length === 1 ? 'entry looks' : 'entries look'} like descriptions
              </p>
              <div className="flex flex-wrap gap-1">
                {candidates.map((n) => (
                  <Badge key={n} variant="secondary">
                    {n}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {candidates.length > 0 && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button size="sm" variant="secondary" className="text-destructive" disabled={busy}>
                    {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
                    Remove {candidates.length}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove {candidates.length} descriptor entries?</AlertDialogTitle>
                    <AlertDialogDescription>
                      {candidates.join(', ')}.
                      <br />
                      <br />
                      Their reference images are deleted and every face labelled with them goes back to
                      unnamed — the detections are real, so the next Cast ID run decides who they are
                      properly. Characters you added by hand are not touched unless their name reads as a
                      description.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={purge}>Remove them</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            <Button size="sm" variant="secondary" onClick={refreshEmbeddings} disabled={busy}>
              <RefreshCw />
              Rebuild face vectors
            </Button>
            <Button size="sm" variant="ghost" onClick={load} disabled={busy}>
              Refresh
            </Button>
          </div>
        </div>
      </details>
    </div>
  )
}
