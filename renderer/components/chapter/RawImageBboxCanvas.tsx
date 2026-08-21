import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  Eye,
  EyeOff,
  Frame,
  Loader2,
  Maximize2,
  MousePointer2,
  Trash2,
  Undo2,
  UserRoundPlus,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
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

type Mode = 'idle' | 'draw' | 'char'

type DragState =
  | { kind: 'draft'; start: { x: number; y: number } }
  | { kind: 'move' | 'resize'; panelId: number; handle?: HandleId; origBox: Box; startNat: { x: number; y: number } }

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v))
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
    hint: 'Click a box to select · drag to move · corners to resize · ↑↓←→ to nudge',
  },
  {
    id: 'draw' as const,
    label: 'Panel',
    shortcut: 'B',
    icon: Frame,
    hint: 'Drag on the image to draw panel boxes · Esc when done',
  },
  {
    id: 'char' as const,
    label: 'Character',
    shortcut: 'C',
    icon: UserRoundPlus,
    hint: 'Drag a box around a character’s face, then name them',
  },
]

const ZOOM_MIN = 1
const ZOOM_MAX = 4
const ZOOM_STEP = 0.5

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

function DraftRect({
  box,
  natSize,
  variant,
  showSize = false,
}: {
  box: Box
  natSize: NatSize
  variant: 'panel' | 'character' | 'pendingCharacter'
  showSize?: boolean
}) {
  const n = normalizeBox(box)
  const style: React.CSSProperties = {
    position: 'absolute',
    left: pct(n.x1, natSize.w),
    top: pct(n.y1, natSize.h),
    width: pct(n.x2 - n.x1, natSize.w),
    height: pct(n.y2 - n.y1, natSize.h),
    pointerEvents: 'none',
  }
  const cls =
    variant === 'panel'
      ? 'border-2 border-dashed border-amber-400 bg-amber-400/20'
      : variant === 'character'
        ? 'border-2 border-dashed border-violet-400 bg-violet-400/20'
        : 'border-2 border-solid border-violet-400 bg-violet-400/10 ring-2 ring-violet-400/30'
  return (
    <div style={style} className={cls}>
      {showSize && <SizeTag box={n} />}
    </div>
  )
}

/** Square thumbnail of a bbox region, cropped purely with background-position. */
function CropPreview({
  imageUrl,
  box,
  natSize,
  size = 72,
}: {
  imageUrl: string
  box: Box
  natSize: NatSize
  size?: number
}) {
  const n = normalizeBox(box)
  const { w, h } = boxSize(n)
  if (!w || !h || !natSize.w) return null
  const scale = size / Math.max(w, h)
  return (
    <div
      className="shrink-0 overflow-hidden rounded-md border bg-muted"
      style={{ width: size, height: size }}
    >
      <div
        className="h-full w-full"
        style={{
          backgroundImage: `url(${imageUrl})`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: `${natSize.w * scale}px ${natSize.h * scale}px`,
          backgroundPosition: `${(size - w * scale) / 2 - n.x1 * scale}px ${(size - h * scale) / 2 - n.y1 * scale}px`,
        }}
      />
    </div>
  )
}

/**
 * Ported from TheNarrator's `PanelBboxEditor` — overlay `<div>`s positioned by
 * percentage over the raw chapter image (not a `<canvas>`; a full-res webtoon
 * image would make a canvas allocate a huge GPU texture). All bbox math is in
 * natural (full-resolution) image pixels; percentages keep the overlay
 * pixel-aligned with the `<img>` regardless of its rendered CSS size — which is
 * also what lets the zoom control simply resize the wrapper.
 */
export function RawImageBboxCanvas({
  imageUrl,
  seriesSlug,
  chapterId,
  panels,
  characterCount = 0,
  onPanelsChanged,
  onCharacterSaved,
}: {
  imageUrl: string
  seriesSlug: string
  chapterId: number
  panels: BboxPanel[]
  characterCount?: number
  onPanelsChanged: () => void | Promise<void>
  onCharacterSaved?: () => void | Promise<void>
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

  const [selected, setSelected] = useState<number | null>(null)
  const [hovered, setHovered] = useState<number | null>(null)
  const [mode, setMode] = useState<Mode>('idle')
  const [draft, setDraft] = useState<Box | null>(null)
  const [pendingChar, setPendingChar] = useState<Box | null>(null)
  const [charName, setCharName] = useState('')
  const [charDesc, setCharDesc] = useState('')

  const [zoom, setZoom] = useState(1)
  const [showBoxes, setShowBoxes] = useState(true)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savingChar, setSavingChar] = useState(false)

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

  const handleImgLoad = () => {
    const img = imgRef.current
    if (img) setNatSize({ w: img.naturalWidth, h: img.naturalHeight })
    setImgLoaded(true)
  }

  const switchMode = (next: Mode) => {
    setMode(next)
    setDraft(null)
    setPendingChar(null)
    if (next !== 'idle') setSelected(null)
  }

  const beginDraft = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode === 'idle' || pendingChar || !imgRef.current) return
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
        else if (mode === 'char') setPendingChar(box)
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
    const n = normalizeBox(box)
    await getTrpc().panels.updateBbox.mutate({
      panelId,
      bbox: { x1: Math.round(n.x1), y1: Math.round(n.y1), x2: Math.round(n.x2), y2: Math.round(n.y2) },
    })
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

  const saveCharacter = async () => {
    if (!charName.trim()) {
      toast.error('Character name is required')
      return
    }
    if (!pendingChar) return
    setSavingChar(true)
    try {
      const box = normalizeBox(pendingChar)
      await getTrpc().characters.createFromChapterBbox.mutate({
        seriesSlug,
        chapterId,
        name: charName.trim(),
        description: charDesc.trim() || undefined,
        bbox: { x1: Math.round(box.x1), y1: Math.round(box.y1), x2: Math.round(box.x2), y2: Math.round(box.y2) },
      })
      toast.success(`Saved character “${charName.trim()}”`)
      setPendingChar(null)
      setCharName('')
      setCharDesc('')
      setMode('idle')
      await onCharacterSaved?.()
    } catch (err) {
      toast.error('Failed to save character', { description: String(err) })
    } finally {
      setSavingChar(false)
    }
  }

  const cancelCharacter = () => {
    setPendingChar(null)
    setCharName('')
    setCharDesc('')
    setMode('idle')
  }

  // Keyboard shortcuts. Typing in the character form must never trigger these.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const typing =
        el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)

      if (e.key === 'Escape') {
        if (pendingChar) cancelCharacter()
        else if (mode !== 'idle') switchMode('idle')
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
      if (e.key === 'c' || e.key === 'C') return switchMode('char')

      if ((e.key === 'Delete' || e.key === 'Backspace') && selected !== null) {
        e.preventDefault()
        setConfirmDelete(true)
        return
      }

      if (selected !== null && mode === 'idle') {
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
  }, [mode, selected, pendingChar, dirty, bboxes, natSize])

  const dirtyCount = dirty.size
  const selectedPanel = selected !== null ? panels.find((p) => p.id === selected) : undefined
  const activeMode = MODES.find((m) => m.id === mode)!
  const hint = pendingChar ? 'Name the character, then save — Esc discards the crop' : activeMode.hint
  const drawing = mode !== 'idle'

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-lg border bg-card">
      {/* ── Toolbar ─────────────────────────────────────────────── */}
      <div className="flex flex-col gap-2 border-b bg-muted/30 px-2 py-2">
        <div className="flex items-center gap-2">
          {/* Mode switcher */}
          <div className="flex items-center gap-0.5 rounded-md border bg-background/60 p-0.5">
            {MODES.map((m) => {
              const Icon = m.icon
              const active = mode === m.id
              return (
                <Button
                  key={m.id}
                  size="sm"
                  variant="ghost"
                  aria-pressed={active}
                  title={`${m.label} (${m.shortcut})`}
                  disabled={!!pendingChar && m.id !== 'char'}
                  onClick={() => switchMode(m.id)}
                  className={cn(
                    'h-7 gap-1.5 px-2 text-xs font-medium text-muted-foreground',
                    active && 'bg-primary/15 text-foreground shadow-xs hover:bg-primary/15',
                  )}
                >
                  <Icon className="size-3.5" />
                  {m.label}
                </Button>
              )
            })}
          </div>

          <div className="ml-auto flex items-center gap-1">
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground"
              title={showBoxes ? 'Hide boxes (see raw art)' : 'Show boxes'}
              onClick={() => setShowBoxes((v) => !v)}
            >
              {showBoxes ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground"
              title="Zoom out"
              disabled={zoom <= ZOOM_MIN}
              onClick={() => setZoom((z) => Math.max(ZOOM_MIN, z - ZOOM_STEP))}
            >
              <ZoomOut className="size-3.5" />
            </Button>
            <span className="w-9 text-center font-mono text-[11px] tabular-nums text-muted-foreground">
              {Math.round(zoom * 100)}%
            </span>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground"
              title="Zoom in"
              disabled={zoom >= ZOOM_MAX}
              onClick={() => setZoom((z) => Math.min(ZOOM_MAX, z + ZOOM_STEP))}
            >
              <ZoomIn className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground"
              title="Fit to width"
              disabled={zoom === 1}
              onClick={() => setZoom(1)}
            >
              <Maximize2 className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* Status row: what's selected / what's unsaved / what to do next */}
        <div className="flex min-h-7 items-center gap-2">
          {selectedPanel ? (
            <>
              <Badge variant="secondary" className="font-mono">
                Panel {selectedPanel.panelIndex}
              </Badge>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 gap-1.5 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                title="Delete panel (Del)"
                disabled={deleting}
                onClick={() => setConfirmDelete(true)}
              >
                {deleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                Delete
              </Button>
            </>
          ) : (
            <>
              <Badge variant="outline" className="font-mono">
                {panels.length} {panels.length === 1 ? 'panel' : 'panels'}
              </Badge>
              {characterCount > 0 && (
                <Badge variant="outline" className="font-mono">
                  {characterCount} {characterCount === 1 ? 'character' : 'characters'}
                </Badge>
              )}
            </>
          )}

          {dirtyCount > 0 && (
            <div className="ml-auto flex items-center gap-1">
              <span className="mr-1 flex items-center gap-1.5 text-[11px] font-medium text-amber-400">
                <span className="size-1.5 rounded-full bg-amber-400" />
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
            </div>
          )}
        </div>

        <p className="text-[11px] leading-tight text-muted-foreground">{hint}</p>
      </div>

      {/* ── Character capture form ──────────────────────────────── */}
      {pendingChar && (
        <div className="flex gap-3 border-b bg-violet-500/5 p-3">
          <CropPreview imageUrl={imageUrl} box={pendingChar} natSize={natSize} />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="space-y-1">
              <Label htmlFor="bbox-char-name" className="text-xs">
                Name
              </Label>
              <Input
                id="bbox-char-name"
                autoFocus
                value={charName}
                onChange={(e) => setCharName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void saveCharacter()
                  }
                }}
                placeholder="Major Kang"
                className="h-8"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bbox-char-desc" className="text-xs">
                Description <span className="text-muted-foreground">(optional)</span>
              </Label>
              <Textarea
                id="bbox-char-desc"
                value={charDesc}
                onChange={(e) => setCharDesc(e.target.value)}
                placeholder="Short visual description"
                rows={2}
                className="resize-none text-sm"
              />
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="h-7 flex-1 text-xs" onClick={saveCharacter} disabled={savingChar}>
                {savingChar ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {savingChar ? 'Saving…' : 'Save character'}
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={cancelCharacter}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Image + overlay ─────────────────────────────────────── */}
      <div className="custom-scrollbar relative flex-1 overflow-auto bg-muted/10 p-2">
        <div
          className="relative mx-auto select-none"
          style={{
            width: `${zoom * 100}%`,
            touchAction: 'none',
            cursor: drawing && !pendingChar ? 'crosshair' : 'default',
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
          {!imgLoaded && (
            <div className="absolute inset-0 animate-pulse rounded-md bg-muted" aria-hidden />
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgRef}
            src={imageUrl}
            alt="Full chapter"
            className={cn('block h-auto w-full rounded-md transition-opacity', !imgLoaded && 'opacity-0')}
            draggable={false}
            onLoad={handleImgLoad}
          />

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

          {draft && (
            <DraftRect box={draft} natSize={natSize} variant={mode === 'char' ? 'character' : 'panel'} showSize />
          )}
          {pendingChar && <DraftRect box={pendingChar} natSize={natSize} variant="pendingCharacter" />}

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
