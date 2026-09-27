import { useCallback, useEffect, useState } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { getTrpc } from '@/lib/trpc'
import { FaceGroupCard } from './FaceGroupCard'
import type { RouterOutputs } from '@/lib/trpcTypes'

type FaceGroup = RouterOutputs['characters']['groups']['list'][number]
type CastMember = RouterOutputs['characters']['list'][number]

/**
 * The chapter's unresolved identities.
 *
 * Lives on the chapter workspace, not the series characters page, because
 * groups are per chapter — the resolved members still show up there unchanged.
 *
 * Single-face groups are collapsed by default: group size is the significance
 * signal that replaced the deleted gate, and most size-1 groups are scenery.
 */
export function FaceGroupsSection({
  chapterId,
  characters,
  onResolved,
  onPanelClick,
}: {
  chapterId: number | undefined
  characters: CastMember[]
  onResolved: () => void
  onPanelClick: (panelId: number) => void
}) {
  const [groups, setGroups] = useState<FaceGroup[]>([])
  const [ungrouped, setUngrouped] = useState(0)
  const [showBackground, setShowBackground] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [resolving, setResolving] = useState(false)

  const refetch = useCallback(async () => {
    if (!chapterId) return
    const trpc = getTrpc()
    const [list, stale] = await Promise.all([
      trpc.characters.groups.list.query(chapterId),
      trpc.characters.groups.staleCount.query(chapterId),
    ])
    setGroups(list)
    setUngrouped(stale.ungrouped)
  }, [chapterId])

  useEffect(() => {
    refetch()
  }, [refetch])

  const run = async (groupId: number, work: () => Promise<unknown>, done: string) => {
    setBusyId(groupId)
    try {
      await work()
      await refetch()
      onResolved()
      toast.success(done)
    } catch (err) {
      toast.error('Could not resolve that group', { description: String(err) })
    } finally {
      setBusyId(null)
    }
  }

  const autoResolve = async () => {
    if (!chapterId) return
    setResolving(true)
    try {
      const r = await getTrpc().characters.groups.autoResolve.mutate(chapterId)
      await refetch()
      onResolved()
      const groups = r.named.reduce((n, m) => n + m.groups, 0)
      toast.success(`${r.named.length} character${r.named.length === 1 ? '' : 's'} from ${groups} groups`, {
        description: [
          r.named.map((m) => `${m.name}${m.groups > 1 ? ` (${m.groups} groups)` : ''}`).join(', '),
          `${r.ignored} ignored as scenery`,
          r.skipped.length ? `Left for you: ${r.skipped.join('; ')}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      })
    } catch (err) {
      toast.error('Model resolution failed', { description: String(err) })
    } finally {
      setResolving(false)
    }
  }

  const regroup = async () => {
    if (!chapterId) return
    try {
      await getTrpc().characters.groups.regroup.mutate(chapterId)
      await refetch()
      toast.success('Re-clustered from the cached vectors')
    } catch (err) {
      toast.error('Regroup failed', { description: String(err) })
    }
  }

  if (!chapterId) return null

  const unresolved = groups.filter((g) => g.status === 'unresolved')
  const substantive = unresolved.filter((g) => g.faceCount > 1)
  const ignored = groups.filter((g) => g.status === 'ignored')
  // Collapsed by default: single-face groups are usually scenery, and an
  // ignored group is a decision already taken. Both stay reachable, because a
  // model pass ignores most groups at once and an unreviewable call is an
  // untrustworthy one.
  const hidden = unresolved.length - substantive.length + ignored.length
  const shown = showBackground ? [...unresolved, ...ignored] : substantive

  // A pane with nothing in it is worse than no pane: it eats width the panel
  // gallery wants. castId has not run, or every face is already named.
  if (groups.length === 0 && ungrouped === 0) return null

  return (
    <section className="flex min-h-0 w-[clamp(16rem,20%,24rem)] shrink-0 flex-col">
      {/* Stacked, not a justify-between row: this pane is a fifth of the page,
          and the controls collided with the panel gallery's heading beside it. */}
      <div className="mb-2 flex flex-col items-start gap-1">
        <h2 className="section-label">
          Faces {unresolved.length > 0 && `(${unresolved.length} unresolved)`}
        </h2>
        <div className="flex flex-wrap items-center gap-1">
          {unresolved.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              disabled={resolving || busyId !== null}
              onClick={autoResolve}
              title="One text-only call: names every unresolved group from the chapter's narration"
            >
              {resolving ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Sparkles className="mr-1 size-3" />}
              Resolve with model
            </Button>
          )}
          {hidden > 0 && (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              onClick={() => setShowBackground((v) => !v)}
            >
              {showBackground ? 'Hide' : 'Show'} {hidden} more
            </Button>
          )}
        </div>
      </div>

      {ungrouped > 0 && (
        <p className="mb-2 rounded-md border border-warning/25 bg-warning/10 px-3 py-1.5 text-[11px] text-warning">
          {ungrouped} unnamed face{ungrouped === 1 ? '' : 's'} sit outside any group — a panel’s box moved since
          castId ran.{' '}
          <button type="button" className="font-medium underline" onClick={regroup}>
            Regroup
          </button>
        </p>
      )}

      <div className="custom-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto">
        {shown.length === 0 ? (
          <p className="text-xs text-muted-foreground">Every group in this chapter is resolved.</p>
        ) : (
          shown.map((group) => (
            <FaceGroupCard
              key={group.id}
              group={group}
              characters={characters}
              busy={resolving || busyId === group.id}
              onPanelClick={onPanelClick}
              onRegroup={regroup}
              onName={(input) =>
                run(
                  group.id,
                  () => getTrpc().characters.groups.name.mutate({ groupId: group.id, ...input }),
                  'Group named',
                )
              }
              onIgnore={() =>
                run(group.id, () => getTrpc().characters.groups.ignore.mutate(group.id), 'Marked as scenery')
              }
              onReopen={() =>
                run(group.id, () => getTrpc().characters.groups.reopen.mutate(group.id), 'Back in the queue')
              }
            />
          ))
        )}
      </div>
    </section>
  )
}
