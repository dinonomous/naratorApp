import { Eye, EyeOff, Frame, Loader2, MousePointer2, ScanFace, Trash2, Undo2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type Mode = 'idle' | 'draw'

export const MODES = [
  {
    id: 'idle' as const,
    label: 'Select',
    shortcut: 'V',
    icon: MousePointer2,
    hint: 'Click a box to select · drag to move · corners to resize',
  },
  {
    id: 'draw' as const,
    label: 'Panel',
    shortcut: 'B',
    icon: Frame,
    hint: 'Drag on the image to draw panel boxes · Esc when done',
  },
]

export function BboxToolbar({
  side,
  mode,
  arrowNudge,
  faces,
  panelCount,
  characterCount,
  selectedPanelIndex,
  showFaces,
  showBoxes,
  deleting,
  saving,
  dirtyCount,
  onMode,
  onToggleFaces,
  onToggleBoxes,
  onDelete,
  onRevert,
  onSave,
}: {
  /** Tools in a column right of the page instead of a row above it. */
  side: boolean
  mode: Mode
  arrowNudge: boolean
  faces: { name: string | null }[]
  panelCount: number
  characterCount: number
  /** Set when a panel is selected; otherwise the status shows the chapter's counts. */
  selectedPanelIndex?: number
  showFaces: boolean
  showBoxes: boolean
  deleting: boolean
  saving: boolean
  dirtyCount: number
  onMode: (mode: Mode) => void
  onToggleFaces: () => void
  onToggleBoxes: () => void
  onDelete: () => void
  onRevert: () => void
  onSave: () => void
}) {
  const activeMode = MODES.find((m) => m.id === mode)!
  // One row: tools on the left, what's selected / unsaved on the right. Wraps rather than overflows, since this
  // pane is narrow. As a side column the same pieces stack instead.
  return (
    <div
      className={cn(
        'flex flex-col',
        side ? 'order-last w-60 shrink-0 gap-3 p-3' : 'gap-1.5 border-b px-2 py-1.5',
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {/* Mode switcher — icon-only; the hint line below names the mode. */}
        <div className="flex items-center gap-0.5 rounded-md border bg-background/60 p-0.5">
          {MODES.map((m) => {
            const Icon = m.icon
            const active = mode === m.id
            return (
              <Button
                key={m.id}
                size="icon"
                variant="ghost"
                aria-pressed={active}
                title={`${m.label} (${m.shortcut})`}
                onClick={() => onMode(m.id)}
                className={cn(
                  'size-7 text-muted-foreground',
                  active && 'bg-primary/15 text-foreground shadow-xs hover:bg-primary/15',
                )}
              >
                <Icon className="size-3.5" />
              </Button>
            )
          })}
        </div>

        {faces.length > 0 && (
          <Button
            size="icon"
            variant="ghost"
            className={cn('size-7 text-muted-foreground', showFaces && 'bg-accent text-foreground')}
            title={`${faces.filter((f) => f.name).length}/${faces.length} faces identified — click to toggle`}
            onClick={() => onToggleFaces()}
          >
            <ScanFace className="size-3.5" />
          </Button>
        )}
        <Button
          size="icon"
          variant="ghost"
          className="size-7 text-muted-foreground"
          title={showBoxes ? 'Hide boxes (see raw art)' : 'Show boxes'}
          onClick={() => onToggleBoxes()}
        >
          {showBoxes ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        </Button>

        {/* Status: what's selected, or what the chapter holds. */}
        <div className={cn('flex items-center gap-1.5', side ? 'w-full flex-wrap pt-1' : 'ml-auto')}>
          {selectedPanelIndex !== undefined ? (
            <>
              <Badge variant="secondary" className="font-mono">
                Panel {selectedPanelIndex}
              </Badge>
              <Button
                size="icon"
                variant="ghost"
                className="size-7 text-destructive hover:bg-destructive/10 hover:text-destructive"
                title="Delete panel (Del)"
                disabled={deleting}
                onClick={() => onDelete()}
              >
                {deleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              </Button>
            </>
          ) : (
            <>
              <Badge variant="outline" className="font-mono">
                {panelCount} {panelCount === 1 ? 'panel' : 'panels'}
              </Badge>
              {characterCount > 0 && (
                <Badge variant="outline" className="font-mono">
                  {characterCount} {characterCount === 1 ? 'character' : 'characters'}
                </Badge>
              )}
            </>
          )}

          {dirtyCount > 0 && (
            <>
              <span className="flex items-center gap-1.5 text-[11px] font-medium text-warning">
                <span className="size-1.5 rounded-full bg-warning" />
                {dirtyCount} unsaved
              </span>
              <Button
                size="icon"
                variant="ghost"
                className="size-7 text-muted-foreground"
                title="Discard unsaved bbox edits"
                onClick={onRevert}
                disabled={saving}
              >
                <Undo2 className="size-3.5" />
              </Button>
              <Button size="sm" className="h-7 px-2.5 text-xs" onClick={onSave} disabled={saving}>
                {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </>
          )}
        </div>
      </div>

      <p className={cn('text-[11px] text-muted-foreground', side ? 'leading-relaxed' : 'leading-tight')}>
        {[
          `${activeMode.label}: ${activeMode.hint}`,
          mode === 'idle' && arrowNudge ? '↑↓←→ to nudge' : null,
          mode === 'idle' && faces.length > 0 ? 'click a face to name it' : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </div>
  )
}
