import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { scrollToCenter, useCenteredItem } from '@/hooks/useCenteredItem'
import { cn } from '@/lib/utils'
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

/** Absolute-position style for a box inside its panel, as fractions of the panel. */
function boxStyle(b: Box, nat: NatSize) {
  return { left: pct(b.x1, nat.w), top: pct(b.y1, nat.h), width: pct(b.x2 - b.x1, nat.w), height: pct(b.y2 - b.y1, nat.h) }
}

/**
 * The video-framing rect: the tighter crop inside a panel's bbox that the
 * video stage frames instead of the full panel (which deliberately includes
 * speech bubbles, since vision reads them). The Chunk view's Frames tab.
 *
 * Panels are slides in a vertical snap scroller, so the wheel steps one panel
 * at a time. The centred slide is the one being edited; the rest show the rect
 * they already have. Every gesture saves (drag end, preset, clear): scrolling
 * on is how you leave a panel here, and an edit that waited for Enter would be
 * lost to the wheel.
 */
export function FramingEditor({ panels, onSaved }: { panels: Panel[]; onSaved: () => void | Promise<void> }) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const centered = useCenteredItem(scrollerRef, '[data-slide]', panels)
  const index = Math.max(0, panels.findIndex((p) => String(p.id) === centered))
  const panel = panels[index]
  const natSize: NatSize = { w: panel?.panelWidth ?? 0, h: panel?.panelHeight ?? 0 }

  const wrapRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const draggedRef = useRef(false)
  const altRef = useRef(false)
  // The box as the last pointermove left it, for the save on pointerup.
  const liveBoxRef = useRef<Box | null>(null)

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

  // Moving is scrolling: the slide that lands in the middle becomes `index`.
  const goTo = useCallback(
    (next: number) => {
      const target = panels[clamp(next, 0, panels.length - 1)]
      if (target) scrollToCenter(scrollerRef.current, target.id)
    },
    [panels],
  )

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

  const commit = (next: Box | null) => {
    setBox(next)
    void save(next, false)
  }

  const applyPreset = (preset: Preset) => {
    if (!natSize.w || !natSize.h) return
    const center = box
      ? { x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 }
      : { x: natSize.w / 2, y: natSize.h / 2 }
    const { w, h } = boxSize(centeredBox(natSize, preset.ratio))
    const x1 = clamp(center.x - w / 2, 0, natSize.w - w)
    const y1 = clamp(center.y - h / 2, 0, natSize.h - h)
    commit({ x1, y1, x2: x1 + w, y2: y1 + h })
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
    liveBoxRef.current = box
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
    const clamped = {
      x1: clamp(next.x1, 0, natSize.w),
      y1: clamp(next.y1, 0, natSize.h),
      x2: clamp(next.x2, 0, natSize.w),
      y2: clamp(next.y2, 0, natSize.h),
    }
    liveBoxRef.current = clamped
    setBox(clamped)
  }

  const onPointerUp = () => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    if (drag.kind !== 'draft') {
      if (draggedRef.current && liveBoxRef.current) void save(normalizeBox(liveBoxRef.current), false)
      return
    }
    const b = normalizeBox(draft ?? { x1: drag.start.x, y1: drag.start.y, x2: drag.start.x, y2: drag.start.y })
    setDraft(null)
    const { w, h } = boxSize(b)
    if (w >= MIN_BOX_SIZE && h >= MIN_BOX_SIZE) commit(b)
    else if (draggedRef.current) toast.info(`Box too small — needs at least ${MIN_BOX_SIZE}px on each side`)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (e.ctrlKey || e.metaKey) return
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
        commit(null)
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
  // A panel with no rect of its own shows the 16:9 prefill until it's kept.
  const suggested = !panel.trimBbox && n !== null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1">
        <div ref={scrollerRef} className="custom-scrollbar h-full snap-y snap-mandatory overflow-y-auto">
          {panels.map((p, i) =>
            i !== index ? (
              <StaticSlide key={p.id} panel={p} index={i} onPick={goTo} />
            ) : (
              <Slide key={p.id} panel={p}>
                <div
                  ref={wrapRef}
                  className="relative touch-none select-none"
                  onPointerDown={beginDraft}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                >
                  <SlideImage panel={p} />
                  <span className="order-tag absolute left-2 top-2">{p.panelIndex}</span>

                  {n && natSize.w > 0 && (
                    <div
                      className={cn(
                        'absolute cursor-move border-2 border-emerald-400 bg-emerald-400/10',
                        suggested && 'border-dashed',
                      )}
                      style={boxStyle(n, natSize)}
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
                        {suggested ? ' · suggested, Enter keeps it' : ''}
                      </span>
                    </div>
                  )}

                  {d && (
                    <div
                      className="absolute border-2 border-dashed border-amber-400 bg-amber-400/20"
                      style={boxStyle(d, natSize)}
                    />
                  )}
                </div>
              </Slide>
            ),
          )}
        </div>

        <div className="absolute right-3 top-1/2 flex -translate-y-1/2 flex-col items-center gap-1 rounded-full border bg-card p-1 shadow-sm">
          <Button variant="ghost" size="icon" className="size-7" onClick={() => goTo(index - 1)} disabled={index === 0} aria-label="Previous panel">
            <ChevronUp />
          </Button>
          <span className="font-mono text-[11px] leading-tight tabular-nums text-muted-foreground">
            {index + 1}/{panels.length}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => goTo(index + 1)}
            disabled={index === panels.length - 1}
            aria-label="Next panel"
          >
            <ChevronDown />
          </Button>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t px-3 py-2 text-[12px] text-muted-foreground">
        <div className="flex items-center gap-1">
          {PRESETS.map((p) => (
            <Button
              key={p.key}
              size="sm"
              variant={activePreset?.key === p.key ? 'default' : 'secondary'}
              onClick={() => applyPreset(p)}
            >
              {p.label} <span className="opacity-60">{p.digit}</span>
            </Button>
          ))}
        </div>
        <span className="min-w-0 flex-1">
          <kbd className="rounded border px-1">Alt</kbd>+drag free-form · <kbd className="rounded border px-1">J</kbd>/
          <kbd className="rounded border px-1">K</kbd> next/prev · <kbd className="rounded border px-1">⌫</kbd> clear ·{' '}
          <kbd className="rounded border px-1">Enter</kbd> keep &amp; next
        </span>
        {saving && <Loader2 className="size-3.5 animate-spin" />}
        <Button size="sm" variant="ghost" onClick={() => commit(null)} disabled={saving}>
          Clear
        </Button>
        <Button size="sm" onClick={() => void save(box, true)} disabled={saving}>
          Keep &amp; next
        </Button>
      </div>
    </div>
  )
}

/**
 * One panel's slot in the snap scroller. A size container, so the image can be
 * capped at the slide's height (cqh): a percentage max-height has no height to
 * resolve against here.
 */
function Slide({ panel, children }: { panel: Panel; children: React.ReactNode }) {
  return (
    <div
      data-slide
      data-id={panel.id}
      className="flex h-full snap-center items-center justify-center p-6 @container-size"
    >
      {children}
    </div>
  )
}

function SlideImage({ panel }: { panel: Panel }) {
  return (
    <img
      src={panel.imageUrl ?? undefined}
      alt={`Panel ${panel.panelIndex}`}
      width={panel.panelWidth}
      height={panel.panelHeight}
      loading="lazy"
      decoding="async"
      draggable={false}
      className="block h-auto max-h-[100cqh] w-auto max-w-[100cqw]"
    />
  )
}

/**
 * Every slide but the one being edited: its saved rect, click to go there.
 * Memoised because a drag re-renders the editor on every pointermove, and
 * these ~60 slides have nothing to do with it.
 */
const StaticSlide = memo(function StaticSlide({
  panel,
  index,
  onPick,
}: {
  panel: Panel
  index: number
  onPick: (index: number) => void
}) {
  return (
    <Slide panel={panel}>
      <button
        type="button"
        onClick={() => onPick(index)}
        className="relative opacity-50 outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring/60"
        aria-label={`Go to panel ${panel.panelIndex}`}
      >
        <SlideImage panel={panel} />
        {panel.trimBbox && (
          <span
            className="pointer-events-none absolute border-2 border-emerald-400"
            style={boxStyle(normalizeBox(panel.trimBbox), { w: panel.panelWidth, h: panel.panelHeight })}
          />
        )}
        <span className="order-tag absolute left-2 top-2">{panel.panelIndex}</span>
      </button>
    </Slide>
  )
})
