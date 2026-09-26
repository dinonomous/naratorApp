import { useState } from 'react'
import { EyeOff, Loader2, Scissors, Undo2, UserRoundCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { CropPreview } from './CropPreview'
import { FaceTagMenu } from './FaceTagMenu'
import type { RouterOutputs } from '@/lib/trpcTypes'

type FaceGroup = RouterOutputs['characters']['groups']['list'][number]
type CastMember = RouterOutputs['characters']['list'][number]

/** Face thumbnails shown before the row scrolls. */
const VISIBLE_FACES = 8
/** Solo-panel lines quoted under the thumbnails — enough to name someone, not a wall. */
const CONTEXT_LINES = 2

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
}: {
  group: FaceGroup
  characters: CastMember[]
  busy: boolean
  onName: (input: { castMemberId?: number; name?: string; description?: string }) => void
  onIgnore: () => void
  onReopen: () => void
  onRegroup: () => void
  onPanelClick: (panelId: number) => void
}) {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)

  const context = group.appearances.filter((a) => a.solo && (a.narration || a.scene)).slice(0, CONTEXT_LINES)
  const lead = group.appearances[0]

  return (
    <div
      className={cn(
        'rounded-lg border p-3',
        group.status === 'named' && 'border-primary/40 bg-primary/5',
        group.status === 'ignored' && 'opacity-50',
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-xs font-medium">
          {group.castMemberName ?? `${group.faceCount} face${group.faceCount === 1 ? '' : 's'}`}
          <span className="ml-2 font-normal text-muted-foreground">
            {group.appearances.length} panel{group.appearances.length === 1 ? '' : 's'}
            {group.hasSoloPanel ? '' : ' · no solo panel'}
          </span>
        </p>
        {group.status !== 'unresolved' && (
          <span className="text-[11px] text-muted-foreground">{group.status}</span>
        )}
      </div>

      <div className="custom-scrollbar mb-2 flex gap-1.5 overflow-x-auto pb-1">
        {group.appearances.slice(0, VISIBLE_FACES).map((a) => (
          <button key={a.faceId} type="button" onClick={() => onPanelClick(a.panelId)} title={`Panel ${a.panelIndex}`}>
            <CropPreview
              imageUrl={a.imageUrl}
              box={a.box}
              natSize={{ w: a.panelWidth, h: a.panelHeight }}
              size={56}
            />
          </button>
        ))}
        {group.appearances.length > VISIBLE_FACES && (
          <div className="flex size-14 shrink-0 items-center justify-center rounded-md border text-[11px] text-muted-foreground">
            +{group.appearances.length - VISIBLE_FACES}
          </div>
        )}
      </div>

      <p className="mb-2 text-[11px] text-muted-foreground">
        Panels{' '}
        {group.appearances.map((a, i) => (
          <span key={a.faceId}>
            {i > 0 && ', '}
            <button
              type="button"
              className={cn('hover:underline', a.solo && 'font-semibold text-foreground')}
              onClick={() => onPanelClick(a.panelId)}
            >
              {a.panelIndex}
            </button>
          </span>
        ))}
        {group.coPresent.length > 0 && <> · with {group.coPresent.join(', ')}</>}
      </p>

      {context.map((a) => (
        <p key={a.faceId} className="mb-1 line-clamp-2 text-[11px] leading-snug text-muted-foreground">
          <span className="font-medium text-foreground">p{a.panelIndex}</span> {a.narration ?? a.scene}
        </p>
      ))}

      <div className="mt-2 flex flex-wrap gap-1.5">
        {group.status === 'ignored' ? (
          <Button size="sm" variant="outline" className="h-7 flex-1 text-[11px]" disabled={busy} onClick={onReopen}>
            <Undo2 className="mr-1 size-3" />
            Put it back
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              variant="outline"
              className="h-7 flex-1 text-[11px]"
              disabled={busy}
              onClick={(e) => setMenuAt({ x: e.clientX, y: e.clientY })}
            >
              {busy ? <Loader2 className="mr-1 size-3 animate-spin" /> : <UserRoundCheck className="mr-1 size-3" />}
              Name
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-[11px]" disabled={busy} onClick={onIgnore}>
              <EyeOff className="mr-1 size-3" />
              Ignore
            </Button>
            {group.faceCount > 1 && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-[11px]"
                disabled={busy}
                onClick={onRegroup}
                title="Re-cluster this chapter — the groups are drawn again from the cached vectors"
              >
                <Scissors className="mr-1 size-3" />
                Split
              </Button>
            )}
          </>
        )}
      </div>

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
