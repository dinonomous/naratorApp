import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, ChevronDown, Loader2, RefreshCw, ScanFace, ShieldCheck, Trash2 } from 'lucide-react'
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
  const [suspects, setSuspects] = useState<
    {
      refId: number
      member: string
      rival: string
      own: number
      rivalScore: number
      chapterNumber: number
      url: string | null
    }[]
  >([])
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const trpc = getTrpc()
      const [s, c, leaning] = await Promise.all([
        trpc.characters.registryStats.query(seriesSlug),
        trpc.characters.descriptorCandidates.query(seriesSlug),
        trpc.characters.suspectReferences.query(seriesSlug),
      ])
      setStats(s)
      setCandidates(c.removed)
      setSuspects(leaning)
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

  const reidentify = async () => {
    setBusy(true)
    try {
      const res = await getTrpc().characters.reidentifySeries.mutate(seriesSlug)
      await load()
      await onChanged()
      toast.success(`Named ${res.named} more ${res.named === 1 ? 'face' : 'faces'}`, {
        description: `Re-matched ${res.chapters} chapters against the current cast. ${res.stillUnnamed} faces are still unnamed.`,
      })
    } catch (err) {
      toast.error('Re-identify failed', { description: String(err) })
    } finally {
      setBusy(false)
    }
  }

  const dropReference = async (refId: number) => {
    setBusy(true)
    try {
      await getTrpc().characters.removeReference.mutate(refId)
      await load()
      await onChanged()
      toast.success('Reference removed', { description: 'Face vectors rebuilt for the whole series.' })
    } catch (err) {
      toast.error('Could not remove that reference', { description: String(err) })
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

          {suspects.length > 0 && (
            <div className="space-y-2">
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-primary">
                <AlertTriangle className="size-3.5 text-warning" />
                {suspects.length} {suspects.length === 1 ? 'reference looks' : 'references look'} like someone else
              </p>
              <p className="text-[12px] text-muted-foreground">
                Each of these is filed under one character but resembles another more closely. A wrong
                reference drags its character&apos;s face vector toward a face that is not them, and because
                the corpus is shared it degrades every other character too. Check the crop and drop the ones
                that are genuinely mistagged.
              </p>
              <ul className="space-y-1">
                {suspects.map((s) => (
                  <li key={s.refId} className="flex items-center gap-2.5 rounded-lg border bg-background px-2 py-1.5">
                    {s.url ? (
                      <img
                        src={s.url}
                        alt={`Reference for ${s.member}`}
                        className="size-10 shrink-0 rounded-md object-cover"
                      />
                    ) : (
                      <div className="screentone size-10 shrink-0 rounded-md" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-[12px]">
                      <b className="font-semibold text-primary">{s.member}</b>{' '}
                      <span className="text-muted-foreground">ch{s.chapterNumber} · looks more like</span>{' '}
                      <b className="font-semibold text-warning">{s.rival}</b>{' '}
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {s.own.toFixed(2)} vs {s.rivalScore.toFixed(2)}
                      </span>
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="shrink-0 text-destructive"
                      disabled={busy}
                      onClick={() => dropReference(s.refId)}
                    >
                      <Trash2 />
                      Drop
                    </Button>
                  </li>
                ))}
              </ul>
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
            <Button
              size="sm"
              variant="secondary"
              onClick={reidentify}
              disabled={busy}
              title="Re-match every chapter's detected faces against the current cast. Keeps every name and decision you made."
            >
              {busy ? <Loader2 className="animate-spin" /> : <ScanFace />}
              Re-identify chapters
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
