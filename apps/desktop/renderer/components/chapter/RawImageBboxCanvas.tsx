import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  Eye,
  EyeOff,
  Frame,
  Loader2,
  MousePointer2,
  ScanFace,
  Trash2,
  Undo2,
} from 'lucide-react'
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
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'
import { getTrpc } from '@/lib/trpc'
import { FaceBoxOverlay, type Face } from '@/components/FaceBoxOverlay'
import { FaceTagMenu } from './FaceTagMenu'
import type { RouterOutputs } from '@/lib/trpcTypes'
import {
  clientToNat,
  normalizeBox,
  boxSize,
  pct,
  HANDLE_PX,
  MIN_BOX_SIZE,
  PALETTE,
  type Box,
  type HandleId,
  type NatSize,
} from './bboxGeometry'

export type BboxPanel = {
  id: number
  panelIndex: number
  bboxX1: number | null
  bboxY1: number | null
  bboxX2: number | null
  bboxY2: number | null
}

/** A castId face box translated out of its panel's crop space into raw-image pixels. */
export type RawFace = Face & { panelId: number; panelIndex: number }

type CastMember = RouterOutputs['characters']['list'][number]

type Mode = 'idle' | 'draw'

type DragState =
  | { kind: 'draft'; start: { x: number; y: number } }
  | { kind: 'move' | 'resize'; panelId: number; handle?: HandleId; origBox: Box; startNat: { x: number; y: number } }

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v))
}

function putBbox(panelId: number, box: Box) {
  const n = normalizeBox(box)
  return getTrpc().panels.updateBbox.mutate({
    panelId,
    bbox: { x1: Math.round(n.x1), y1: Math.round(n.y1), x2: Math.round(n.x2), y2: Math.round(n.y2) },
  })
}

const HANDLES: { id: HandleId; cursor: string }[] = [
  { id: 'tl', cursor: 'nwse-resize' },
  { id: 'tr', cursor: 'nesw-resize' },
  { id: 'bl', cursor: 'nesw-resize' },
  { id: 'br', cursor: 'nwse-resize' },
]

const MODES = [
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

/** Live w×h readout pinned under a box while it is being drawn or resized. */
function SizeTag({ box, className }: { box: Box; className?: string }) {
  const { w, h } = boxSize(normalizeBox(box))
  return (
    <span
      className={cn(
        'pointer-events-none absolute -bottom-6 left-0 rounded bg-background/90 px-1.5 py-0.5 font-mono text-[10px] leading-tight text-foreground shadow-sm ring-1 ring-border',
        className,
      )}
    >
      {Math.round(w)} × {Math.round(h)}
    </span>
  )
}

/** Live preview rectangle while a panel box is being dragged out. */
function DraftRect({ box, natSize, showSize = false }: { box: Box; natSize: NatSize; showSize?: boolean }) {
  const n = normalizeBox(box)
  const style: React.CSSProperties = {
    position: 'absolute',
    left: pct(n.x1, natSize.w),
    top: pct(n.y1, natSize.h),
    width: pct(n.x2 - n.x1, natSize.w),
    height: pct(n.y2 - n.y1, natSize.h),
    pointerEvents: 'none',
  }
  return (
    <div style={style} className="border-2 border-dashed border-amber-400 bg-amber-400/20">
      {showSize && <SizeTag box={n} />}
    </div>
  )
}

/**
 * Overlay `<div>`s positioned by
 * percentage over the raw chapter image (not a `<canvas>`; a full-res webtoon
 * image would make a canvas allocate a huge GPU texture). All bbox math is in
 * natural (full-resolution) image pixels; percentages keep the overlay
 * pixel-aligned with the `<img>` regardless of its rendered CSS size.
 *
 * Character tagging is never hand-drawn here — the castId stage finds every
 * face and its bbox, so the interaction is click-to-correct on the model's own
 * detections. Pass `faces` (already translated into raw-image pixels) and this
 * view hosts that flow too, which is what the editor page uses instead of a
 * per-panel gallery. Omit them and the canvas is panels-only, as before.
 */
export function RawImageBboxCanvas({
  imageUrl,
  chapterId,
  panels,
  faces = [],
  characters = [],
  activePanelId = null,
  arrowNudge = true,
  onPanelsChanged,
  onFaceAssigned,
  onSelectPanel,
  className,
  side = false,
}: {
  imageUrl: string
  chapterId: number
  panels: BboxPanel[]
  /** castId face boxes in raw-image pixel space — see `RawFace`. */
  faces?: RawFace[]
  characters?: CastMember[]
  /** Selection driven from outside (the editor's playhead). */
  activePanelId?: number | null
  /**
   * Whether ↑↓←→ nudge the selected box. Off for hosts that own those keys —
   * the editor steps the playhead with them, and both firing would silently
   * dirty a bbox on every clip step.
   */
  arrowNudge?: boolean
  onPanelsChanged: () => void | Promise<void>
  onFaceAssigned?: () => void | Promise<void>
  onSelectPanel?: (panelId: number) => void
  className?: string
  /**
   * Tools in a column right of the page instead of a row above it: for hosts
   * wide enough to spare the width (the chapter's Chunk view), where the tall
   * strip wants every pixel of height.
   */
  side?: boolean
}) {
  const imgRef = useRef<HTMLImageElement>(null)
  const dragRef = useRef<DragState | null>(null)
  // Set while a pointer drag actually moves, so the click that ends the drag
  // doesn't fall through to the canvas and clear the selection.
  const draggedRef = useRef(false)

  const [natSize, setNatSize] = useState<NatSize>({ w: 0, h: 0 })
  const [imgLoaded, setImgLoaded] = useState(false)
  const [bboxes, setBboxes] = useState<Record<number, Box>>({})
  const [dirty, setDirty] = useState<Set<number>>(new Set())
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const bboxesRef = useRef(bboxes)
  bboxesRef.current = bboxes
  const onPanelsChangedRef = useRef(onPanelsChanged)
  onPanelsChangedRef.current = onPanelsChanged

  // Unmounting drops local state, and the chapter page unmounts this on every
  // tab or view switch: save what was moved but not yet saved rather than lose it.
  useEffect(
    () => () => {
      const ids = [...dirtyRef.current].filter((id) => bboxesRef.current[id])
      if (ids.length === 0) return
      Promise.all(ids.map((id) => putBbox(id, bboxesRef.current[id])))
        .then(() => {
          toast.success(`Saved ${ids.length} box change${ids.length === 1 ? '' : 's'}`)
          return onPanelsChangedRef.current()
        })
        .catch((err) => toast.error('Failed to save box changes', { description: String(err) }))
    },
    [],
  )

  const [selected, setSelected] = useState<number | null>(null)
  const [hovered, setHovered] = useState<number | null>(null)
  const [mode, setMode] = useState<Mode>('idle')
  const [draft, setDraft] = useState<Box | null>(null)

  const [showBoxes, setShowBoxes] = useState(true)
  const [showFaces, setShowFaces] = useState(true)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [saving, setSaving] = useState(false)

  // Which detected face the tag popup is open for, and where to anchor it.
  const [activeFace, setActiveFace] = useState<RawFace | null>(null)
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null)
  const [assigning, setAssigning] = useState(false)

  // Follow an externally-driven selection (the editor moves it with the
  // playhead). Internal selection calls back out, so the two converge rather
  // than fighting: the callback sets the same id this effect then re-applies.
  useEffect(() => {
    if (activePanelId !== null) setSelected(activePanelId)
  }, [activePanelId])

  // Merge server panels into local state, preserving any not-yet-saved edit.
  useEffect(() => {
    setBboxes((prev) => {
      const next: Record<number, Box> = {}
      for (const p of panels) {
        if (dirtyRef.current.has(p.id) && prev[p.id]) {
          next[p.id] = prev[p.id]
          continue
        }
        if (p.bboxX1 != null && p.bboxY1 != null && p.bboxX2 != null && p.bboxY2 != null) {
          next[p.id] = { x1: p.bboxX1, y1: p.bboxY1, x2: p.bboxX2, y2: p.bboxY2 }
        }
      }
      return next
    })
    // Drop selection/dirty for panels that no longer exist (e.g. after delete).
    const ids = new Set(panels.map((p) => p.id))
    setSelected((s) => (s !== null && !ids.has(s) ? null : s))
    setDirty((prev) => {
      const next = new Set([...prev].filter((id) => ids.has(id)))
      return next.size === prev.size ? prev : next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panels])

  /**
   * Prefer the downscaled preview: the raw strip is a ~100k-pixel-tall PNG the
   * renderer has to decode whole before anything paints. Boxes stay in RAW
   * coordinates — natSize comes from the query's true width/height, never from
   * the displayed image — so nothing about the geometry changes.
   */
  const [preview, setPreview] = useState<{ url: string; width: number; height: number } | null>(null)
  // Nothing is requested until this resolves: naming the raw image as a
  // fallback `src` would start the very download the preview exists to avoid.
  const [previewSettled, setPreviewSettled] = useState(false)
  useEffect(() => {
    let cancelled = false
    getTrpc()
      .chapters.preview.query(chapterId)
      .then((p) => {
        if (cancelled) return
        if (p) {
          setPreview(p)
          setNatSize({ w: p.width, h: p.height })
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setPreviewSettled(true)
      })
    return () => {
      cancelled = true
    }
  }, [chapterId])

  const handleImgLoad = () => {
    const img = imgRef.current
    // Only the full-size fallback describes the raw space; the preview's own
    // pixels are smaller, and its true size already came from the query.
    if (img && !preview) setNatSize({ w: img.naturalWidth, h: img.naturalHeight })
    setImgLoaded(true)
  }

  const switchMode = (next: Mode) => {
    setMode(next)
    setDraft(null)
    if (next !== 'idle') setSelected(null)
  }

  const beginDraft = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode === 'idle' || !imgRef.current) return
    const rect = imgRef.current.getBoundingClientRect()
    const start = clientToNat(e.clientX, e.clientY, rect, natSize)
    dragRef.current = { kind: 'draft', start }
    draggedRef.current = false
    setDraft({ x1: start.x, y1: start.y, x2: start.x, y2: start.y })
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const beginBoxDrag = (e: React.PointerEvent<HTMLDivElement>, panelId: number, handle?: HandleId) => {
    e.stopPropagation()
    if (mode !== 'idle' || !imgRef.current) return
    const box = bboxes[panelId]
    if (!box) return
    setSelected(panelId)
    onSelectPanel?.(panelId)
    const rect = imgRef.current.getBoundingClientRect()
    const startNat = clientToNat(e.clientX, e.clientY, rect, natSize)
    dragRef.current = handle
      ? { kind: 'resize', panelId, handle, origBox: box, startNat }
      : { kind: 'move', panelId, origBox: box, startNat }
    draggedRef.current = false
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || !imgRef.current) return
    draggedRef.current = true
    const rect = imgRef.current.getBoundingClientRect()
    const cur = clientToNat(e.clientX, e.clientY, rect, natSize)

    if (drag.kind === 'draft') {
      setDraft({ x1: drag.start.x, y1: drag.start.y, x2: cur.x, y2: cur.y })
      return
    }

    const dx = cur.x - drag.startNat.x
    const dy = cur.y - drag.startNat.y
    const o = drag.origBox
    let next: Box
    if (drag.kind === 'move') {
      next = { x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy }
    } else {
      next = { ...o }
      if (drag.handle === 'tl') { next.x1 = o.x1 + dx; next.y1 = o.y1 + dy }
      if (drag.handle === 'tr') { next.x2 = o.x2 + dx; next.y1 = o.y1 + dy }
      if (drag.handle === 'bl') { next.x1 = o.x1 + dx; next.y2 = o.y2 + dy }
      if (drag.handle === 'br') { next.x2 = o.x2 + dx; next.y2 = o.y2 + dy }
    }
    next = {
      x1: clamp(next.x1, 0, natSize.w),
      y1: clamp(next.y1, 0, natSize.h),
      x2: clamp(next.x2, 0, natSize.w),
      y2: clamp(next.y2, 0, natSize.h),
    }
    setBboxes((prev) => ({ ...prev, [drag.panelId]: next }))
    setDirty((prev) => (prev.has(drag.panelId) ? prev : new Set(prev).add(drag.panelId)))
  }

  const createPanel = async (box: Box) => {
    setAdding(true)
    try {
      const result = await getTrpc().panels.add.mutate({ chapterId, bbox: box })
      toast.success(`Added panel #${result.panelIndex}`)
      setSelected(result.panelId)
      await onPanelsChanged()
    } catch (err) {
      toast.error('Failed to add panel', { description: String(err) })
    } finally {
      setAdding(false)
    }
  }

  const onPointerUp = () => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return

    if (drag.kind === 'draft') {
      const box = normalizeBox(draft ?? { x1: drag.start.x, y1: drag.start.y, x2: drag.start.x, y2: drag.start.y })
      setDraft(null)
      const { w, h } = boxSize(box)
      if (w >= MIN_BOX_SIZE && h >= MIN_BOX_SIZE) {
        // Draw mode stays armed so a whole chapter can be boxed without
        // re-arming the tool between panels; Esc (or Select) exits.
        if (mode === 'draw') void createPanel(box)
      } else if (draggedRef.current) {
        toast.info(`Box too small — needs at least ${MIN_BOX_SIZE}px on each side`)
      }
    }
  }

  const nudgeSelected = (dx: number, dy: number) => {
    if (selected === null) return
    const box = bboxes[selected]
    if (!box) return
    const next: Box = {
      x1: clamp(box.x1 + dx, 0, natSize.w),
      y1: clamp(box.y1 + dy, 0, natSize.h),
      x2: clamp(box.x2 + dx, 0, natSize.w),
      y2: clamp(box.y2 + dy, 0, natSize.h),
    }
    setBboxes((prev) => ({ ...prev, [selected]: next }))
    setDirty((prev) => (prev.has(selected) ? prev : new Set(prev).add(selected)))
  }

  const saveBbox = async (panelId: number) => {
    const box = bboxes[panelId]
    if (!box) return
    await putBbox(panelId, box)
    setDirty((prev) => {
      if (!prev.has(panelId)) return prev
      const next = new Set(prev)
      next.delete(panelId)
      return next
    })
  }

  const saveAllDirty = async () => {
    if (dirty.size === 0 || saving) return
    setSaving(true)
    try {
      for (const id of [...dirty]) await saveBbox(id)
      toast.success('Saved bbox changes')
      await onPanelsChanged()
    } catch (err) {
      toast.error('Failed to save changes', { description: String(err) })
    } finally {
      setSaving(false)
    }
  }

  /** Throws away local edits by re-reading the server boxes. */
  const revertDirty = () => {
    const next: Record<number, Box> = {}
    for (const p of panels) {
      if (p.bboxX1 != null && p.bboxY1 != null && p.bboxX2 != null && p.bboxY2 != null) {
        next[p.id] = { x1: p.bboxX1, y1: p.bboxY1, x2: p.bboxX2, y2: p.bboxY2 }
      }
    }
    setBboxes(next)
    setDirty(new Set())
  }

  const deleteSelected = async () => {
    if (selected === null) return
    const panel = panels.find((p) => p.id === selected)
    if (!panel) return

    setDeleting(true)
    try {
      const others = [...dirty].filter((id) => id !== selected)
      if (others.length > 0) {
        for (const id of others) await saveBbox(id)
        toast.success(`Saved ${others.length} bbox change(s) first`)
      }
      await getTrpc().panels.remove.mutate(selected)
      toast.success(`Deleted panel #${panel.panelIndex}`)
      setSelected(null)
      await onPanelsChanged()
    } catch (err) {
      toast.error('Failed to delete panel', { description: String(err) })
    } finally {
      setDeleting(false)
    }
  }

  const closeFaceMenu = () => {
    setActiveFace(null)
    setMenuAnchor(null)
  }

  /** Shared by both FaceTagMenu branches — only name/description/mode differ. */
  const assignFace = async (
    name: string,
    description: string | undefined,
    assignMode: 'replace' | 'add',
    message: string,
  ) => {
    if (!activeFace) return
    setAssigning(true)
    try {
      await getTrpc().characters.assignDetectedFace.mutate({
        faceId: activeFace.id,
        name,
        description,
        mode: assignMode,
      })
      toast.success(message)
      closeFaceMenu()
      await onFaceAssigned?.()
    } catch (err) {
      toast.error('Failed to assign character', { description: String(err) })
    } finally {
      setAssigning(false)
    }
  }

  const unassignFace = async () => {
    if (!activeFace) return
    setAssigning(true)
    try {
      await getTrpc().characters.unassignDetectedFace.mutate(activeFace.id)
      toast.success('Unassigned')
      closeFaceMenu()
      await onFaceAssigned?.()
    } catch (err) {
      toast.error('Failed to unassign', { description: String(err) })
    } finally {
      setAssigning(false)
    }
  }

  // Keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const typing =
        el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)

      if (e.key === 'Escape') {
        if (mode !== 'idle') switchMode('idle')
        else setSelected(null)
        return
      }
      if (typing) return

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void saveAllDirty()
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return

      if (e.key === 'v' || e.key === 'V') return switchMode('idle')
      if (e.key === 'b' || e.key === 'B') return switchMode('draw')

      if ((e.key === 'Delete' || e.key === 'Backspace') && selected !== null) {
        e.preventDefault()
        setConfirmDelete(true)
        return
      }

      if (arrowNudge && selected !== null && mode === 'idle') {
        const step = e.shiftKey ? 10 : 1
        if (e.key === 'ArrowLeft') { e.preventDefault(); nudgeSelected(-step, 0) }
        else if (e.key === 'ArrowRight') { e.preventDefault(); nudgeSelected(step, 0) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); nudgeSelected(0, -step) }
        else if (e.key === 'ArrowDown') { e.preventDefault(); nudgeSelected(0, step) }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, selected, dirty, bboxes, natSize, arrowNudge])

  const dirtyCount = dirty.size
  const selectedPanel = selected !== null ? panels.find((p) => p.id === selected) : undefined
  const activeMode = MODES.find((m) => m.id === mode)!
  const drawing = mode !== 'idle'

  return (
    <div
      className={cn(
        'flex h-full overflow-hidden rounded-xl border bg-card',
        side ? 'flex-row justify-center' : 'flex-col',
        className,
      )}
    >
      {/* ── Toolbar ─────────────────────────────────────────────────
          One row: tools on the left, what's selected / unsaved on the right.
          Wraps rather than overflows, since this pane is narrow. As a side
          column the same pieces stack instead. */}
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
                  onClick={() => switchMode(m.id)}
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
              onClick={() => setShowFaces((v) => !v)}
            >
              <ScanFace className="size-3.5" />
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="size-7 text-muted-foreground"
            title={showBoxes ? 'Hide boxes (see raw art)' : 'Show boxes'}
            onClick={() => setShowBoxes((v) => !v)}
          >
            {showBoxes ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
          </Button>

          {/* Status: what's selected, or what the chapter holds. */}
          <div className={cn('flex items-center gap-1.5', side ? 'w-full flex-wrap pt-1' : 'ml-auto')}>
            {selectedPanel ? (
              <>
                <Badge variant="secondary" className="font-mono">
                  Panel {selectedPanel.panelIndex}
                </Badge>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  title="Delete panel (Del)"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(true)}
                >
                  {deleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                </Button>
              </>
            ) : (
              <>
                <Badge variant="outline" className="font-mono">
                  {panels.length} {panels.length === 1 ? 'panel' : 'panels'}
                </Badge>
                {characters.length > 0 && (
                  <Badge variant="outline" className="font-mono">
                    {characters.length} {characters.length === 1 ? 'character' : 'characters'}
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
                  onClick={revertDirty}
                  disabled={saving}
                >
                  <Undo2 className="size-3.5" />
                </Button>
                <Button size="sm" className="h-7 px-2.5 text-xs" onClick={saveAllDirty} disabled={saving}>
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

      {/* ── Image + overlay ─────────────────────────────────────── */}
      <div
        className={cn(
          'custom-scrollbar relative overflow-auto bg-muted/10 p-2',
          side ? 'w-1/2 min-w-88 shrink-0 border-x' : 'flex-1',
        )}
      >
        <div
          className="relative w-full select-none"
          style={{
            touchAction: 'none',
            cursor: drawing ? 'crosshair' : 'default',
          }}
          onPointerDown={beginDraft}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onClick={() => {
            if (draggedRef.current) {
              draggedRef.current = false
              return
            }
            if (mode === 'idle') setSelected(null)
          }}
        >
          {previewSettled && (
            <img
              ref={imgRef}
              src={preview?.url ?? imageUrl}
              alt="Full chapter"
              className="block h-auto w-full rounded-md"
              draggable={false}
              onLoad={handleImgLoad}
            />
          )}

          {showBoxes &&
            panels.map((panel, i) => {
              const box = bboxes[panel.id]
              if (!box) return null
              const isSelected = selected === panel.id
              const isHovered = hovered === panel.id
              const isDirty = dirty.has(panel.id)
              const color = PALETTE[i % PALETTE.length]
              return (
                <div
                  key={panel.id}
                  onPointerDown={(e) => beginBoxDrag(e, panel.id)}
                  onClick={(e) => e.stopPropagation()}
                  onPointerEnter={() => setHovered(panel.id)}
                  onPointerLeave={() => setHovered((h) => (h === panel.id ? null : h))}
                  className="absolute transition-colors"
                  style={{
                    left: pct(box.x1, natSize.w),
                    top: pct(box.y1, natSize.h),
                    width: pct(box.x2 - box.x1, natSize.w),
                    height: pct(box.y2 - box.y1, natSize.h),
                    border: `2px ${isDirty ? 'dashed' : 'solid'} ${color}`,
                    backgroundColor: isSelected ? `${color}26` : isHovered ? `${color}14` : 'transparent',
                    boxShadow: isSelected ? `0 0 0 2px ${color}, 0 0 0 4px rgb(0 0 0 / 0.35)` : undefined,
                    cursor: mode === 'idle' ? 'move' : 'crosshair',
                    pointerEvents: drawing ? 'none' : 'auto',
                  }}
                >
                  <span
                    className="absolute left-0 top-0 rounded-br px-1 text-[10px] font-semibold leading-tight text-black/85"
                    style={{ backgroundColor: color }}
                  >
                    {panel.panelIndex}
                  </span>
                  {isSelected && mode === 'idle' && (
                    <>
                      {HANDLES.map((h) => (
                        <div
                          key={h.id}
                          onPointerDown={(e) => beginBoxDrag(e, panel.id, h.id)}
                          className="absolute rounded-full border-2 bg-background shadow-sm"
                          style={{
                            width: HANDLE_PX,
                            height: HANDLE_PX,
                            borderColor: color,
                            cursor: h.cursor,
                            left: h.id === 'tl' || h.id === 'bl' ? -HANDLE_PX / 2 : undefined,
                            right: h.id === 'tr' || h.id === 'br' ? -HANDLE_PX / 2 : undefined,
                            top: h.id === 'tl' || h.id === 'tr' ? -HANDLE_PX / 2 : undefined,
                            bottom: h.id === 'bl' || h.id === 'br' ? -HANDLE_PX / 2 : undefined,
                          }}
                        />
                      ))}
                      <SizeTag box={box} />
                    </>
                  )}
                </div>
              )
            })}

          {/* Face boxes are siblings of the panel boxes, not children: they are
              already in raw-image pixels, so the same percentage positioning
              works with the full image as the denominator. Hidden while drawing
              so they can't swallow a drag. */}
          {showFaces && !drawing && (
            <FaceBoxOverlay
              faces={faces}
              panelWidth={natSize.w}
              panelHeight={natSize.h}
              onSelect={(face, point) => {
                setActiveFace(face as RawFace)
                setMenuAnchor(point)
              }}
            />
          )}

          {draft && <DraftRect box={draft} natSize={natSize} showSize />}

          {adding && (
            <div className="absolute inset-0 flex items-center justify-center rounded-md bg-background/60 text-sm text-muted-foreground backdrop-blur-[1px]">
              <Loader2 className="mr-2 size-4 animate-spin" />
              Adding panel…
            </div>
          )}

          {imgLoaded && panels.length === 0 && mode === 'idle' && (
            <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center p-4">
              <div className="pointer-events-auto rounded-md border bg-background/90 px-3 py-2 text-center text-xs text-muted-foreground shadow-sm backdrop-blur">
                No panels yet — run the chunk stage, or{' '}
                <button
                  type="button"
                  className="font-medium text-foreground underline underline-offset-2"
                  onClick={() => switchMode('draw')}
                >
                  draw them by hand
                </button>
                .
              </div>
            </div>
          )}
        </div>
      </div>

      {activeFace && menuAnchor && (
        <FaceTagMenu
          anchor={menuAnchor}
          imageUrl={imageUrl}
          box={activeFace}
          natSize={natSize}
          characters={characters}
          busy={assigning}
          onPickExisting={(character) =>
            assignFace(character.name, undefined, 'add', `Added a reference to “${character.name}”`)
          }
          onCreateNew={(name, description) =>
            assignFace(name, description || undefined, 'replace', `Saved character “${name}”`)
          }
          onUnassign={unassignFace}
          onClose={closeFaceMenu}
          subtitle={
            activeFace.name
              ? `Panel ${activeFace.panelIndex} · model says ${activeFace.name} — confirm or correct`
              : `Panel ${activeFace.panelIndex} · model guessed ${activeFace.best} but wasn't confident`
          }
          highlightName={activeFace.name ?? activeFace.best}
          named={activeFace.name !== null}
        />
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete panel {selectedPanel?.panelIndex}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Remaining panels are renumbered, and every vision/narration/audio result for this
              panel is removed. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={deleteSelected}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
