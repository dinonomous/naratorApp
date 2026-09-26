import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, Crop, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import {
  clientToNat,
  normalizeBox,
  boxSize,
  pct,
  MIN_BOX_SIZE,
  type Box,
  type HandleId,
  type NatSize,
} from './bboxGeometry'

type Panel = RouterOutputs['panels']['listForChapter'][number]

type Preset = { key: string; label: string; ratio: number; digit: string }

/** Matches OUT_W/OUT_H (main/features/video/kenBurnsGeometry.ts) plus the common vertical-video shapes. */
const PRESETS: Preset[] = [
  { key: '16:9', label: '16:9', ratio: 16 / 9, digit: '1' },
  { key: '4:5', label: '4:5', ratio: 4 / 5, digit: '2' },
  { key: '1:1', label: '1:1', ratio: 1, digit: '3' },
  { key: '9:16', label: '9:16', ratio: 9 / 16, digit: '4' },
]

/** How close a freely-resized box's ratio must be to a preset before it snaps. */
const SNAP_TOLERANCE = 0.03

const HANDLES: HandleId[] = ['tl', 'tr', 'bl', 'br']

type DragState =
  | { kind: 'draft'; start: { x: number; y: number } }
  | { kind: 'move' | 'resize'; handle?: HandleId; origBox: Box; startNat: { x: number; y: number } }

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/** The largest box of `ratio` centered in `nat` — the prefill for a panel with no rect yet. */
function centeredBox(nat: NatSize, ratio: number): Box {
  let w = nat.w
  let h = w / ratio
  if (h > nat.h) {
    h = nat.h
    w = h * ratio
  }
  const x1 = (nat.w - w) / 2
  const y1 = (nat.h - h) / 2
  return { x1, y1, x2: x1 + w, y2: y1 + h }
}

/** The closest preset to a (normalized) box's aspect ratio, if within SNAP_TOLERANCE. */
function nearestPreset(box: Box): Preset | null {
  const { w, h } = boxSize(box)
  if (!w || !h) return null
  const ratio = w / h
  let best: Preset | null = null
  let bestDiff = Infinity
  for (const p of PRESETS) {
    const diff = Math.abs(ratio - p.ratio) / p.ratio
    if (diff < bestDiff) {
      bestDiff = diff
      best = p
    }
  }
  return best && bestDiff < SNAP_TOLERANCE ? best : null
}

/** Re-fits the box's height to `ratio` from its (already-moved) width, anchored at the corner opposite `handle`. */
function applyRatio(box: Box, handle: HandleId, ratio: number): Box {
  const { w } = boxSize(box)
  const targetH = w / ratio
  const next = { ...box }
  if (handle === 'tl' || handle === 'tr') next.y1 = box.y2 - targetH
  else next.y2 = box.y1 + targetH
  return next
}

/**
 * One-panel-at-a-time editor for the video-framing rect — the tighter crop
 * inside a panel's bbox that the video stage frames instead of the full panel
 * (which deliberately includes speech bubbles, since vision reads them).
 *
 * A dedicated full-screen mode rather than a `PanelCard` overlay: labeling
 * every panel in a chapter is a bulk keyboard task (1-4 preset, J/K
 * prev/next, Enter save-and-advance), which wants one big image, not a
 * masonry cell.
 */
export function FramingEditor({
  panels,
  startPanelId,
  onClose,
  onSaved,
}: {
  panels: Panel[]
  startPanelId?: number | null
  onClose: () => void
  onSaved: () => void | Promise<void>
}) {
  const [index, setIndex] = useState(() => {
    const i = startPanelId != null ? panels.findIndex((p) => p.id === startPanelId) : -1
    return i >= 0 ? i : 0
  })
  const panel = panels[index]
  const natSize: NatSize = { w: panel?.panelWidth ?? 0, h: panel?.panelHeight ?? 0 }

  const wrapRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const draggedRef = useRef(false)
  const altRef = useRef(false)

  const [box, setBox] = useState<Box | null>(null)
  const [draft, setDraft] = useState<Box | null>(null)
  const [saving, setSaving] = useState(false)

  // Load this panel's own rect, or prefill the largest 16:9 centered in it —
  // so the common case is one keystroke (Enter) rather than a drag.
  useEffect(() => {
    if (!panel) return
    setDraft(null)
    if (panel.trimBbox) setBox(panel.trimBbox)
    else if (natSize.w && natSize.h) setBox(centeredBox(natSize, PRESETS[0].ratio))
    else setBox(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel?.id])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') altRef.current = true
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') altRef.current = false
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [])

  const goTo = useCallback((next: number) => setIndex(clamp(next, 0, panels.length - 1)), [panels.length])

  const save = useCallback(
    async (nextBox: Box | null, advance: boolean) => {
      if (!panel) return
      setSaving(true)
      try {
        await getTrpc().panels.setTrimBbox.mutate({
          panelId: panel.id,
          box: nextBox
            ? {
                x1: Math.round(nextBox.x1),
                y1: Math.round(nextBox.y1),
                x2: Math.round(nextBox.x2),
                y2: Math.round(nextBox.y2),
              }
            : null,
        })
        await onSaved()
        if (advance) goTo(index + 1)
      } catch (err) {
        toast.error('Failed to save framing rect', { description: String(err) })
      } finally {
        setSaving(false)
      }
    },
    [panel, index, goTo, onSaved],
  )

  const applyPreset = (preset: Preset) => {
    if (!natSize.w || !natSize.h) return
    const center = box
      ? { x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 }
      : { x: natSize.w / 2, y: natSize.h / 2 }
    const { w, h } = boxSize(centeredBox(natSize, preset.ratio))
    const x1 = clamp(center.x - w / 2, 0, natSize.w - w)
    const y1 = clamp(center.y - h / 2, 0, natSize.h - h)
    setBox({ x1, y1, x2: x1 + w, y2: y1 + h })
  }

  const beginDraft = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!wrapRef.current || box) return
    const rect = wrapRef.current.getBoundingClientRect()
    const start = clientToNat(e.clientX, e.clientY, rect, natSize)
    dragRef.current = { kind: 'draft', start }
    draggedRef.current = false
    setDraft({ x1: start.x, y1: start.y, x2: start.x, y2: start.y })
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const beginBoxDrag = (e: React.PointerEvent<HTMLDivElement>, handle?: HandleId) => {
    e.stopPropagation()
    if (!wrapRef.current || !box) return
    const rect = wrapRef.current.getBoundingClientRect()
    const startNat = clientToNat(e.clientX, e.clientY, rect, natSize)
    dragRef.current = { kind: handle ? 'resize' : 'move', handle, origBox: box, startNat }
    draggedRef.current = false
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || !wrapRef.current) return
    draggedRef.current = true
    const rect = wrapRef.current.getBoundingClientRect()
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
      if (drag.handle === 'tl') {
        next.x1 = o.x1 + dx
        next.y1 = o.y1 + dy
      }
      if (drag.handle === 'tr') {
        next.x2 = o.x2 + dx
        next.y1 = o.y1 + dy
      }
      if (drag.handle === 'bl') {
        next.x1 = o.x1 + dx
        next.y2 = o.y2 + dy
      }
      if (drag.handle === 'br') {
        next.x2 = o.x2 + dx
        next.y2 = o.y2 + dy
      }
      if (!altRef.current && drag.handle) {
        const preset = nearestPreset(normalizeBox(next))
        if (preset) next = applyRatio(normalizeBox(next), drag.handle, preset.ratio)
      }
    }
    setBox({
      x1: clamp(next.x1, 0, natSize.w),
      y1: clamp(next.y1, 0, natSize.h),
      x2: clamp(next.x2, 0, natSize.w),
      y2: clamp(next.y2, 0, natSize.h),
    })
  }

  const onPointerUp = () => {
    const drag = dragRef.current
    dragRef.current = null
    if (drag?.kind !== 'draft') return
    const b = normalizeBox(draft ?? { x1: drag.start.x, y1: drag.start.y, x2: drag.start.x, y2: drag.start.y })
    setDraft(null)
    const { w, h } = boxSize(b)
    if (w >= MIN_BOX_SIZE && h >= MIN_BOX_SIZE) setBox(b)
    else if (draggedRef.current) toast.info(`Box too small — needs at least ${MIN_BOX_SIZE}px on each side`)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (e.key === 'j' || e.key === 'J') {
        e.preventDefault()
        goTo(index + 1)
        return
      }
      if (e.key === 'k' || e.key === 'K') {
        e.preventDefault()
        goTo(index - 1)
        return
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault()
        setBox(null)
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        void save(box, true)
        return
      }
      const preset = PRESETS.find((p) => p.digit === e.key)
      if (preset) {
        e.preventDefault()
        applyPreset(preset)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, index, goTo, save])

  if (!panel) return null

  const n = box ? normalizeBox(box) : null
  const d = draft ? normalizeBox(draft) : null
  const activePreset = n ? nearestPreset(n) : null

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background/97 backdrop-blur-sm">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <Crop className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-medium">Video framing — panel #{panel.panelIndex}</h2>
          <span className="text-xs text-muted-foreground">
            {index + 1} / {panels.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {PRESETS.map((p) => (
            <Button
              key={p.key}
              size="sm"
              variant={activePreset?.key === p.key ? 'default' : 'outline'}
              className="h-7 px-2 text-[11px]"
              onClick={() => applyPreset(p)}
            >
              {p.label} <span className="ml-1 text-muted-foreground/70">{p.digit}</span>
            </Button>
          ))}
          <Button variant="ghost" size="icon" className="ml-2 size-7" onClick={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </div>

      <div className="flex flex-1 items-center justify-center gap-2 overflow-hidden p-4">
        <Button variant="ghost" size="icon" onClick={() => goTo(index - 1)} disabled={index === 0}>
          <ChevronLeft className="size-5" />
        </Button>

        <div
          ref={wrapRef}
          className="relative touch-none select-none"
          onPointerDown={beginDraft}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          {panel.imageUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={panel.imageUrl}
              alt={`Panel ${panel.panelIndex}`}
              className="block max-h-[calc(100vh-11rem)] max-w-[85vw] w-auto h-auto object-contain"
              draggable={false}
            />
          )}

          {n && natSize.w > 0 && (
            <div
              className="absolute cursor-move border-2 border-emerald-400 bg-emerald-400/10"
              style={{
                left: pct(n.x1, natSize.w),
                top: pct(n.y1, natSize.h),
                width: pct(n.x2 - n.x1, natSize.w),
                height: pct(n.y2 - n.y1, natSize.h),
              }}
              onPointerDown={(e) => beginBoxDrag(e)}
            >
              {HANDLES.map((h) => (
                <div
                  key={h}
                  onPointerDown={(e) => beginBoxDrag(e, h)}
                  className="absolute size-3 rounded-full border-2 border-emerald-500 bg-background"
                  style={{
                    left: h.includes('l') ? -6 : undefined,
                    right: h.includes('r') ? -6 : undefined,
                    top: h.includes('t') ? -6 : undefined,
                    bottom: h.includes('b') ? -6 : undefined,
                    cursor: h === 'tl' || h === 'br' ? 'nwse-resize' : 'nesw-resize',
                  }}
                />
              ))}
              <span className="pointer-events-none absolute -bottom-6 left-0 whitespace-nowrap rounded bg-background/90 px-1.5 py-0.5 font-mono text-[10px] leading-tight text-foreground shadow-sm ring-1 ring-border">
                {Math.round(n.x2 - n.x1)} × {Math.round(n.y2 - n.y1)}
                {activePreset ? ` · ${activePreset.label}` : ''}
              </span>
            </div>
          )}

          {d && (
            <div
              className="absolute border-2 border-dashed border-amber-400 bg-amber-400/20"
              style={{
                left: pct(d.x1, natSize.w),
                top: pct(d.y1, natSize.h),
                width: pct(d.x2 - d.x1, natSize.w),
                height: pct(d.y2 - d.y1, natSize.h),
              }}
            />
          )}
        </div>

        <Button variant="ghost" size="icon" onClick={() => goTo(index + 1)} disabled={index === panels.length - 1}>
          <ChevronRight className="size-5" />
        </Button>
      </div>

      <div className="flex items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
        <span>
          <kbd className="rounded border px-1">1</kbd>-<kbd className="rounded border px-1">4</kbd> preset ·{' '}
          <kbd className="rounded border px-1">Alt</kbd>+drag free-form ·{' '}
          <kbd className="rounded border px-1">J</kbd>/<kbd className="rounded border px-1">K</kbd> prev/next ·{' '}
          <kbd className="rounded border px-1">⌫</kbd> clear · <kbd className="rounded border px-1">Enter</kbd> save
          &amp; next
        </span>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => void save(null, false)} disabled={saving}>
            Clear
          </Button>
          <Button size="sm" onClick={() => void save(box, true)} disabled={saving}>
            {saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
            Save &amp; next
          </Button>
        </div>
      </div>
    </div>
  )
}
