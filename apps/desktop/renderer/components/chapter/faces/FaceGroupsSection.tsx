import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, ScanFace, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import { PanelCard } from './PanelCard'
import { getTrpc } from '@/lib/trpc'
import { FaceGroupCard } from './FaceGroupCard'
import { StagePane } from '../StagePane'
import { LabellingToolbar, useLabelledPanels } from '@/components/dev/LabellingToolbar'
import type { RouterOutputs } from '@/lib/trpcTypes'

type FaceGroup = RouterOutputs['characters']['groups']['list'][number]
type CastMember = RouterOutputs['characters']['list'][number]
type Panel = RouterOutputs['panels']['listForChapter'][number]

/**
 * The chapter's unresolved identities: Cast ID's view.
 *
 * Lives on the chapter workspace, not the series characters page, because
 * groups are per chapter — the resolved members still show up there unchanged.
 * `aside` sits right of the groups (the page puts the clicked panel there).
 *
 * Single-face groups are collapsed by default: group size is the significance
 * signal that replaced the deleted gate, and most size-1 groups are scenery.
 */
export function FaceGroupsSection({
  chapterId,
  characters,
  panels,
  onResolved,
  onPanelClick,
  onClose,
  aside,
  activePanelId,
  reloadKey,
}: {
  chapterId: number | undefined
  characters: CastMember[]
  /**
   * Every panel in the chapter with its detected faces — the groups view
   * only shows faces that made it into a cluster, so a face that's
   * ungrouped or grouped wrong is invisible there. This tab is the escape
   * hatch: every box, every panel, click to correct.
   */
  panels: Panel[]
  onResolved: () => void
  onPanelClick: (panelId: number) => void
  onClose: () => void
  aside?: React.ReactNode
  activePanelId?: number | null
  /**
   * Changes when the Cast ID stage runs again: the groups are written by main,
   * so a run finishing in the pipeline column leaves this view holding the
   * previous chapter's clustering until something tells it to re-read.
   */
  reloadKey?: string
}) {
  const [groups, setGroups] = useState<FaceGroup[] | null>(null)
  const [ungrouped, setUngrouped] = useState(0)
  const [showBackground, setShowBackground] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [resolving, setResolving] = useState(false)
  const [tab, setTab] = useState<'groups' | 'panels'>('groups')
  // Dev builds only: the All-panels tab as a labelling pass (speakers or free text); see components/dev.
  const shownPanels = useLabelledPanels(panels)

  const refetch = useCallback(async () => {
    if (!chapterId) return
    const trpc = getTrpc()
    const [list, stale] = await Promise.all([
      trpc.characters.groups.list.query(chapterId),
      trpc.characters.groups.staleCount.query(chapterId),
    ])
    setGroups(list)
    setUngrouped(stale.ungrouped)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reloadKey is a re-read signal, not an input
  }, [chapterId, reloadKey])

  useEffect(() => {
    refetch()
  }, [refetch])

  // Arrive with the first group's lead panel open beside it, rather than an
  // empty column waiting for a click. Once per chapter: after that the user
  // picks, and closing the preview stays closed.
  const openedFor = useRef<number | null>(null)
  useEffect(() => {
    const lead = groups?.find((g) => g.status === 'unresolved')?.appearances[0]
    if (!lead || openedFor.current === chapterId) return
    openedFor.current = chapterId ?? null
    onPanelClick(lead.panelId)
  }, [groups, chapterId, onPanelClick])

  const run = async (groupId: number, work: () => Promise<unknown>, done: string) => {
    setBusyId(groupId)
    try {
      await work()
      await refetch()
      onResolved()
      toast.success(done)
    } catch (err) {
      reportError('Could not resolve that group', err)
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
      reportError('Model resolution failed', err)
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
      reportError('Regroup failed', err)
    }
  }

  const all = groups ?? []
  const unresolved = all.filter((g) => g.status === 'unresolved')
  const substantive = unresolved.filter((g) => g.faceCount > 1)
  const ignored = all.filter((g) => g.status === 'ignored')
  const named = all.filter((g) => g.status === 'named')
  // Collapsed by default: single-face groups are usually scenery, and an
  // ignored or already-named group is a decision already taken. All stay
  // reachable, because a model pass ignores most groups at once and a later
  // correction has to reach the ones it named.
  const hidden = unresolved.length - substantive.length + ignored.length + named.length
  const shown = showBackground ? [...unresolved, ...ignored, ...named] : substantive

  return (
    <StagePane
      stage="castId"
      onClose={onClose}
      toolbar={
        <>
          <div className="mr-1 flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
            <button
              type="button"
              onClick={() => setTab('groups')}
              className={cn(
                'rounded-md px-2 py-1 text-[12px] font-medium transition-colors',
                tab === 'groups' ? 'bg-background shadow-sm' : 'text-muted-foreground',
              )}
            >
              {unresolved.length > 0 ? `To review · ${unresolved.length}` : 'Groups'}
            </button>
            <button
              type="button"
              onClick={() => setTab('panels')}
              className={cn(
                'rounded-md px-2 py-1 text-[12px] font-medium transition-colors',
                tab === 'panels' ? 'bg-background shadow-sm' : 'text-muted-foreground',
              )}
              title="Every panel with its detected face boxes — for a face that's wrong or missing from a group"
            >
              All panels · {panels.length}
            </button>
          </div>
          {tab === 'groups' && unresolved.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={resolving || busyId !== null}
              onClick={autoResolve}
              title="One text-only call: names every unresolved group from the chapter's narration"
            >
              {resolving ? <Loader2 className="animate-spin" /> : <Sparkles />}
              Resolve with model
            </Button>
          )}
          {tab === 'groups' && hidden > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setShowBackground((v) => !v)}>
              {showBackground ? 'Hide' : 'Show'} {hidden} more
            </Button>
          )}
          {tab === 'panels' && <LabellingToolbar panels={panels} />}
          {tab === 'panels' && ungrouped > 0 && (
            <Button size="sm" variant="ghost" onClick={regroup}>
              Regroup {ungrouped} stray face{ungrouped === 1 ? '' : 's'}
            </Button>
          )}
        </>
      }
    >
      {tab === 'groups' && ungrouped > 0 && (
        <p className="shrink-0 border-b bg-warning/8 px-3 py-2 text-[12px] text-warning">
          {ungrouped} unnamed face{ungrouped === 1 ? '' : 's'} sit outside any group — a panel’s box moved since castId ran.{' '}
          <button type="button" className="font-medium underline" onClick={regroup}>
            Regroup
          </button>
        </p>
      )}

      <div className="flex min-h-0 flex-1">
        {tab === 'groups' ? (
          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-3">
            {groups === null ? (
              <LoadingState shape="cards" count={3} />
            ) : shown.length === 0 ? (
              <EmptyState
                icon={ScanFace}
                title="No faces waiting for a name"
                description={
                  hidden > 0
                    ? `${hidden} ignored, named or single-face group${hidden === 1 ? ' is' : 's are'} tucked away.`
                    : 'Faces Cast ID can’t match to the cast are grouped here for you to name.'
                }
                action={
                  hidden > 0 && (
                    <Button variant="secondary" onClick={() => setShowBackground(true)}>
                      Show {hidden} more
                    </Button>
                  )
                }
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(26rem,1fr))] items-start gap-3">
                {shown.map((group) => (
                  <FaceGroupCard
                    key={group.id}
                    group={group}
                    characters={characters}
                    busy={busyId === group.id || resolving}
                    onPanelClick={onPanelClick}
                    activePanelId={activePanelId}
                    onRegroup={regroup}
                    onName={(input) =>
                      run(group.id, () => getTrpc().characters.groups.name.mutate({ groupId: group.id, ...input }), 'Group named')
                    }
                    onIgnore={() => run(group.id, () => getTrpc().characters.groups.ignore.mutate(group.id), 'Marked as scenery')}
                    onReopen={() => run(group.id, () => getTrpc().characters.groups.reopen.mutate(group.id), 'Back in the queue')}
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-3">
            {panels.length === 0 ? (
              <EmptyState icon={ScanFace} title="No panels yet" />
            ) : (
              <div
                className={cn(
                  'grid items-start gap-3',
                  shownPanels.large ? 'grid-cols-[repeat(auto-fill,minmax(22rem,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]',
                )}
              >
                {shownPanels.list.map((panel) => (
                  <PanelCard key={panel.id} panel={panel} characters={characters} onDeleted={onResolved} onFaceAssigned={onResolved} />
                ))}
              </div>
            )}
          </div>
        )}
        {aside}
      </div>
    </StagePane>
  )
}
