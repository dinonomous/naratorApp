import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Loader2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Stat } from '@/components/ui/stat'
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

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="h-4 w-4" />
          Registry health
        </CardTitle>
        <CardDescription>
          Only characters with a usable face vector are matched against. Entries that are
          descriptions rather than people compete for faces and teach the namer to invent more.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Characters" value={stats ? String(stats.total) : '—'} />
          <Stat label="Matchable" value={stats ? String(stats.inGallery) : '—'} />
          <Stat label="Not a name" value={stats ? String(stats.descriptors) : '—'} />
          <Stat label="Unnamed faces" value={stats ? String(stats.unnamedFaces) : '—'} />
        </div>

        {stats && stats.inGallery < 2 && (
          <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
            Fewer than two characters have a face vector, so identification is switched off
            entirely — a match needs a runner-up to measure against. Add references, then refresh
            embeddings.
          </p>
        )}

        {candidates.length > 0 && (
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-warning" />
              <p className="text-sm font-medium">{candidates.length} entries look like descriptions</p>
            </div>
            <div className="flex flex-wrap gap-1">
              {candidates.map((n) => (
                <Badge key={n} variant="secondary">
                  {n}
                </Badge>
              ))}
            </div>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button size="sm" variant="destructive" disabled={busy}>
                  {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Trash2 className="mr-1 h-3 w-3" />}
                  Remove all {candidates.length}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Remove {candidates.length} descriptor entries?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {candidates.join(', ')}.
                    <br />
                    <br />
                    Their reference images are deleted and every face labelled with them goes back
                    to unnamed — the detections are real, so the next Cast Enroll run gets to
                    decide who they are properly. Characters you added by hand are not touched
                    unless their name reads as a description.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={purge}>Remove them</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        )}

        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={refreshEmbeddings} disabled={busy}>
            <RefreshCw className="mr-1 h-3 w-3" />
            Rebuild face vectors
          </Button>
          <Button size="sm" variant="ghost" onClick={load} disabled={busy}>
            Refresh
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
