import { useState } from 'react'
import { EyeOff, Loader2, Scissors, Undo2, UserRoundCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { CropPreview } from './CropPreview'
import { FaceTagMenu } from './FaceTagMenu'
import type { RouterOutputs } from '@/lib/trpcTypes'

type FaceGroup = RouterOutputs['characters']['groups']['list'][number]
type CastMember = RouterOutputs['characters']['list'][number]

/** Face thumbnails shown before the rest collapse into a "+N". */
const VISIBLE_FACES = 14
/** Solo-panel lines quoted under the thumbnails — enough to name someone, not a wall. */
const CONTEXT_LINES = 3

/**
 * One identity to resolve: its faces, where they appear, and what the story
 * says there.
 *
 * The solo panels lead, because a panel with one face is the one whose
 * narration refers to this person unambiguously.
 */
export function FaceGroupCard({
  group,
  characters,
  busy,
  onName,
  onIgnore,
  onReopen,
  onRegroup,
  onPanelClick,
  activePanelId,
}: {
  group: FaceGroup
  characters: CastMember[]
  busy: boolean
  onName: (input: { castMemberId?: number; name?: string; description?: string }) => void
  onIgnore: () => void
  onReopen: () => void
  onRegroup: () => void
  onPanelClick: (panelId: number) => void
  /** The panel open beside the groups, marked wherever this group points at it. */
  activePanelId?: number | null
}) {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)

  const context = group.appearances.filter((a) => a.solo && (a.narration || a.scene)).slice(0, CONTEXT_LINES)
  const lead = group.appearances[0]

  const actions =
    group.status === 'ignored' ? (
      <Button size="sm" variant="secondary" disabled={busy} onClick={onReopen}>
        <Undo2 />
        Put it back
      </Button>
    ) : (
      <>
        {group.faceCount > 1 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={onRegroup}
            title="Re-cluster this chapter — the groups are drawn again from the cached vectors"
          >
            <Scissors />
            Split
          </Button>
        )}
        <Button size="sm" variant="secondary" disabled={busy} onClick={onIgnore}>
          <EyeOff />
          Ignore
        </Button>
        <Button size="sm" disabled={busy} onClick={(e) => setMenuAt({ x: e.clientX, y: e.clientY })}>
          {busy ? <Loader2 className="animate-spin" /> : <UserRoundCheck />}
          Name
        </Button>
      </>
    )

  return (
    <div
      className={cn(
        'rounded-xl border bg-card p-3 transition-[border-color,box-shadow] duration-200 hover:border-foreground/15 hover:shadow-sm',
        group.status === 'named' && 'border-success/40 bg-success/5',
        group.status === 'ignored' && 'opacity-60 hover:opacity-100',
      )}
    >
      {/* Who, how often, and what to do about it — one row, so the faces get the height. */}
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-[13px] font-medium text-primary">
          {group.castMemberName ?? `${group.faceCount} face${group.faceCount === 1 ? '' : 's'}`}
          <span className="ml-2 font-normal text-muted-foreground">
            {group.appearances.length} panel{group.appearances.length === 1 ? '' : 's'}
            {group.hasSoloPanel ? '' : ' · no solo panel'}
            {group.status !== 'unresolved' && ` · ${group.status}`}
          </span>
        </p>
        <div className="flex items-center gap-1">{actions}</div>
      </div>

      <div className="mb-3 flex flex-wrap gap-1.5">
        {group.appearances.slice(0, VISIBLE_FACES).map((a) => (
          <button
            key={a.faceId}
            type="button"
            onClick={() => onPanelClick(a.panelId)}
            title={`Panel ${a.panelIndex}`}
            className={cn(
              'rounded-md outline-none transition-transform duration-150 hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring/60',
              a.panelId === activePanelId && 'ring-2 ring-ring ring-offset-1 ring-offset-card',
            )}
          >
            <CropPreview
              imageUrl={a.imageUrl}
              box={a.box}
              natSize={{ w: a.panelWidth, h: a.panelHeight }}
              size={64}
            />
          </button>
        ))}
        {group.appearances.length > VISIBLE_FACES && (
          <div className="flex size-16 shrink-0 items-center justify-center rounded-md border text-[11px] text-muted-foreground">
            +{group.appearances.length - VISIBLE_FACES}
          </div>
        )}
      </div>

      <p className="mb-2 text-[12px] text-muted-foreground">
        Panels{' '}
        {group.appearances.map((a, i) => (
          <span key={a.faceId}>
            {i > 0 && ', '}
            <button
              type="button"
              className={cn(
                'rounded-sm hover:text-foreground hover:underline',
                a.solo && 'font-semibold text-foreground',
                a.panelId === activePanelId && 'bg-fill px-1 text-foreground',
              )}
              onClick={() => onPanelClick(a.panelId)}
            >
              {a.panelIndex}
            </button>
          </span>
        ))}
        {group.coPresent.length > 0 && <> · with {group.coPresent.join(', ')}</>}
      </p>

      {context.length > 0 && (
        <div className="space-y-1">
          {context.map((a) => (
            <button
              key={a.faceId}
              type="button"
              onClick={() => onPanelClick(a.panelId)}
              className="caption-box block w-full px-2 py-1 text-left text-[12px] leading-snug transition-colors hover:border-foreground/20"
            >
              <span className="line-clamp-2">
                <span className="order-tag mr-1 align-[1px]">{a.panelIndex}</span>
                {a.narration ?? a.scene}
              </span>
            </button>
          ))}
        </div>
      )}

      {menuAt && lead && (
        <FaceTagMenu
          anchor={menuAt}
          imageUrl={lead.imageUrl}
          box={lead.box}
          natSize={{ w: lead.panelWidth, h: lead.panelHeight }}
          characters={characters}
          busy={busy}
          subtitle={`Names all ${group.faceCount} face${group.faceCount === 1 ? '' : 's'} in this group`}
          onPickExisting={(c) => {
            setMenuAt(null)
            onName({ castMemberId: c.id })
          }}
          onCreateNew={(name, description) => {
            setMenuAt(null)
            onName({ name, description })
          }}
          onUnassign={() => setMenuAt(null)}
          onClose={() => setMenuAt(null)}
        />
      )}
    </div>
  )
}
