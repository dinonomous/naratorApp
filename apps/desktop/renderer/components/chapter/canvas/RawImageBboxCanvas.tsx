import { useEffect, useRef, useState } from 'react'
import { reportError } from '@/lib/report'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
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
import { FaceBoxOverlay, type Face } from '../faces/FaceBoxOverlay'
import { FaceTagMenu } from '../faces/FaceTagMenu'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { boxSize, nudgeBox, MIN_BOX_SIZE, type Box, type NatSize } from './bboxGeometry'
import { BboxToolbar, type Mode } from './BboxToolbar'
import { DraftRect, PanelBox } from './BboxOverlays'
import { useBboxDrag } from './useBboxDrag'
import { useFaceTagging } from '../faces/useFaceTagging'

export type BboxPanel = {
  id: number
  panelIndex: number
  bboxX1: number | null
  bboxY1: number | null
  bboxX2: number | null
  bboxY2: number | null
  /** castId judged it to be only lettering: OCR reads it instead of the vision model. */
  textOnly?: boolean
  /** Set for an animated panel (plan 36): its frames, which the video loops. */
  framedAnimationUrl?: string | null
}

/** A castId face box translated out of its panel's crop space into raw-image pixels. */
export type RawFace = Face & { panelId: number; panelIndex: number }

type CastMember = RouterOutputs['characters']['list'][number]

/** Natural-image px the mounted-band window moves in. */
const VISIBLE_STEP = 1000

/** The panel's saved box, or null while it has none. */
function panelBox(p: BboxPanel): Box | null {
  return p.bboxX1 != null && p.bboxY1 != null && p.bboxX2 != null && p.bboxY2 != null
    ? { x1: p.bboxX1, y1: p.bboxY1, x2: p.bboxX2, y2: p.bboxY2 }
    : null
}

/** Only a box moved flat against the image edge gets this small; the server refuses it. */
function tooSmall(box: Box): boolean {
  const { w, h } = boxSize(box)
  return w < MIN_BOX_SIZE || h < MIN_BOX_SIZE
}

/** Every box in `ids` in one call: one transaction, one frame-model pass over all of them. */
function putBoxes(chapterId: number, boxes: Record<number, Box>, ids: number[]) {
  return getTrpc().panels.updateBboxes.mutate({ chapterId, boxes: ids.map((panelId) => ({ panelId, box: boxes[panelId] })) })
}

/** Saved boxes have no frame or faces yet: main works them out in a background castId run, which `follow` shows. */
function refreshCast(chapterId: number, follow: ((run: CastRefresh) => void) | undefined) {
  getTrpc()
    .pipeline.refreshCastId.mutate({ chapterId })
    .then(({ runId, queued }) => runId && follow?.({ runId, queued }))
    .catch((err) => reportError('Boxes saved, but finding faces on them did not start', err))
}

export type CastRefresh = { runId: string; queued: boolean }

const boxChanges = (n: number) => `${n} box change${n === 1 ? '' : 's'}`

/**
 * Overlay `<div>`s positioned by
 * percentage over a logical chapter container (not a `<canvas>`; a full-res webtoon
 * image would make a canvas allocate a huge GPU texture). All bbox math is in
 * natural (full-resolution) image pixels; percentages keep the overlay
 * pixel-aligned with its preview bands regardless of their rendered CSS size.
 *
 * Character tagging is never hand-drawn here — the castId stage finds every
 * face and its bbox, so the interaction is click-to-correct on the model's own
 * detections. Pass `faces` (already translated into raw-image pixels) and this
 * view hosts that flow too, which is what the editor page uses instead of a
 * per-panel gallery. Omit them and the canvas is panels-only, as before.
 */
export function RawImageBboxCanvas({
  imageRevision,
  chapterId,
  panels,
  faces = [],
  characters = [],
  activePanelId = null,
  arrowNudge = true,
  onPanelsChanged,
  onCastRefresh,
  onFaceAssigned,
  onSelectPanel,
  className,
  side = false,
}: {
  imageRevision: string | null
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
  /** The background castId run a save or an added box started (`queued`: it waits for the chapter's running one). */
  onCastRefresh?: (run: CastRefresh) => void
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
  const imgRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const followedSelection = useRef<string | null>(null)

  const [natSize, setNatSize] = useState<NatSize>({ w: 0, h: 0 })
  const [visible, setVisible] = useState({ top: 0, bottom: 8000 })
  const [bboxes, setBboxes] = useState<Record<number, Box>>({})
  const [dirty, setDirty] = useState<Set<number>>(new Set())
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const bboxesRef = useRef(bboxes)
  bboxesRef.current = bboxes
  const onPanelsChangedRef = useRef(onPanelsChanged)
  onPanelsChangedRef.current = onPanelsChanged
  const onCastRefreshRef = useRef(onCastRefresh)
  onCastRefreshRef.current = onCastRefresh
  const chapterIdRef = useRef(chapterId)
  chapterIdRef.current = chapterId

  // Unmounting drops local state, and the chapter page unmounts this on every
  // tab or view switch: save what was moved but not yet saved rather than lose it.
  useEffect(
    () => () => {
      const boxes = bboxesRef.current
      const ids = [...dirtyRef.current].filter((id) => boxes[id] && !tooSmall(boxes[id]))
      const skipped = dirtyRef.current.size - ids.length
      if (skipped > 0) toast.warning(`${boxChanges(skipped)} under ${MIN_BOX_SIZE}px not saved`)
      if (ids.length === 0) return
      putBoxes(chapterIdRef.current, boxes, ids)
        .then(() => {
          toast.success(`Saved ${boxChanges(ids.length)}`)
          refreshCast(chapterIdRef.current, onCastRefreshRef.current)
          return onPanelsChangedRef.current()
        })
        .catch((err) => reportError('Failed to save box changes', err))
    },
    [],
  )

  const [selected, setSelected] = useState<number | null>(null)
  const [hovered, setHovered] = useState<number | null>(null)
  const [mode, setMode] = useState<Mode>('idle')
  const [showBoxes, setShowBoxes] = useState(true)
  const [showFaces, setShowFaces] = useState(true)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [saving, setSaving] = useState(false)

  const tagging = useFaceTagging<RawFace>(onFaceAssigned)
  const { activeFace, menuAnchor } = tagging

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
        const box = dirtyRef.current.has(p.id) && prev[p.id] ? prev[p.id] : panelBox(p)
        if (box) next[p.id] = box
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
  }, [panels])

  const [preview, setPreview] = useState<RouterOutputs['chapters']['preview']>(null)
  const [previewError, setPreviewError] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    setPreview(null)
    setNatSize({ w: 0, h: 0 })
    setPreviewError(false)
    getTrpc()
      .chapters.preview.query(chapterId)
      .then((p) => {
        if (cancelled) return
        if (p) {
          setPreview(p)
          setNatSize({ w: p.width, h: p.height })
        } else setPreviewError(true)
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviewError(true)
          reportError('Could not load the chapter preview', err)
        }
      })
    return () => {
      cancelled = true
    }
  }, [chapterId, imageRevision, previewAttempt])

  useEffect(() => {
    const page = imgRef.current
    const scroll = scrollRef.current
    if (!preview || !page || !scroll) return
    const update = () => {
      const bounds = page.getBoundingClientRect()
      const viewport = scroll.getBoundingClientRect()
      if (bounds.width <= 0) return
      const scale = preview.width / bounds.width
      // Snapped to VISIBLE_STEP so a scroll tick that keeps the same bands mounted
      // sets an equal state and React skips re-rendering every box.
      const top = Math.floor(Math.max(0, (viewport.top - bounds.top - viewport.height) * scale) / VISIBLE_STEP) * VISIBLE_STEP
      const bottom =
        Math.ceil(Math.min(preview.height, (viewport.bottom - bounds.top + viewport.height) * scale) / VISIBLE_STEP) * VISIBLE_STEP
      setVisible((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }))
    }
    update()
    scroll.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(scroll)
    observer.observe(page)
    return () => {
      scroll.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [preview])

  useEffect(() => {
    if (activePanelId === null) {
      followedSelection.current = null
      return
    }
    if (!preview || !scrollRef.current || !imgRef.current) return
    const selection = `${preview.revision}:${activePanelId}`
    if (followedSelection.current === selection) return
    const panel = panels.find((p) => p.id === activePanelId)
    if (panel?.bboxY1 == null || panel.bboxY2 == null) return
    followedSelection.current = selection
    const scroll = scrollRef.current
    const page = imgRef.current
    const scale = page.getBoundingClientRect().width / preview.width
    const top = panel.bboxY1 * scale + page.offsetTop
    const bottom = panel.bboxY2 * scale + page.offsetTop
    if (top < scroll.scrollTop || bottom > scroll.scrollTop + scroll.clientHeight) scroll.scrollTo({ top: Math.max(0, top - 24) })
  }, [activePanelId, panels, preview])

  const [faceImageUrl, setFaceImageUrl] = useState<string | null>(null)
  const [faceImageError, setFaceImageError] = useState(false)
  const [faceImageAttempt, setFaceImageAttempt] = useState(0)
  useEffect(() => {
    let cancelled = false
    setFaceImageUrl(null)
    setFaceImageError(false)
    if (!activeFace) return
    const rect = { left: activeFace.x1, top: activeFace.y1, width: activeFace.x2 - activeFace.x1, height: activeFace.y2 - activeFace.y1 }
    getTrpc()
      .chapters.region.query({ chapterId, rect })
      .then((url) => {
        if (!cancelled) {
          setFaceImageUrl(url)
          setFaceImageError(!url)
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setFaceImageError(true)
          reportError('Could not load the face preview', error)
        }
      })
    return () => {
      cancelled = true
    }
  }, [activeFace, chapterId, imageRevision, faceImageAttempt])

  /** A box moved, resized or nudged: keep it locally and mark it unsaved. */
  const changeBox = (panelId: number, box: Box) => {
    setBboxes((prev) => ({ ...prev, [panelId]: box }))
    setDirty((prev) => (prev.has(panelId) ? prev : new Set(prev).add(panelId)))
  }

  const createPanel = async (box: Box) => {
    setAdding(true)
    try {
      const result = await getTrpc().panels.add.mutate({ chapterId, bbox: box })
      toast.success(`Added panel #${result.panelIndex}`)
      refreshCast(chapterId, onCastRefresh)
      setSelected(result.panelId)
      await onPanelsChanged()
    } catch (err) {
      reportError('Failed to add panel', err)
    } finally {
      setAdding(false)
    }
  }

  const { draft, setDraft, draggedRef, beginDraft, beginBoxDrag, onPointerMove, onPointerUp } = useBboxDrag({
    imgRef,
    drawing: mode !== 'idle',
    natSize,
    bboxes,
    onBoxPicked: (panelId) => {
      setSelected(panelId)
      onSelectPanel?.(panelId)
    },
    onBoxChanged: changeBox,
    onDrawn: (box) => void createPanel(box),
  })

  const switchMode = (next: Mode) => {
    setMode(next)
    setDraft(null)
    if (next !== 'idle') setSelected(null)
  }

  const nudgeSelected = (dx: number, dy: number) => {
    if (selected === null) return
    const box = bboxes[selected]
    if (!box) return
    changeBox(selected, nudgeBox(box, dx, dy, natSize))
  }

  const saveAllDirty = async () => {
    if (dirty.size === 0 || saving) return
    const sent = bboxes
    const ids = [...dirty].filter((id) => sent[id])
    const small = panels.filter((p) => ids.includes(p.id) && tooSmall(sent[p.id]))
    if (small.length > 0) {
      toast.error(`Under ${MIN_BOX_SIZE}px on a side: panel ${small.map((p) => `#${p.panelIndex}`).join(', ')}. Resize or revert first.`)
      return
    }
    setSaving(true)
    try {
      await putBoxes(chapterId, sent, ids)
      // A box moved again while the save ran is a new object: it stays unsaved.
      const saved = new Set(ids.filter((id) => bboxesRef.current[id] === sent[id]))
      setDirty((prev) => new Set([...prev].filter((id) => !saved.has(id))))
      toast.success(`Saved ${boxChanges(ids.length)}`)
      refreshCast(chapterId, onCastRefresh)
      await onPanelsChanged()
    } catch (err) {
      reportError('Failed to save box changes', err)
    } finally {
      setSaving(false)
    }
  }

  /** Throws away local edits by re-reading the server boxes. */
  const revertDirty = () => {
    const next: Record<number, Box> = {}
    for (const p of panels) {
      const box = panelBox(p)
      if (box) next[p.id] = box
    }
    setBboxes(next)
    setDirty(new Set())
  }

  const deleteSelected = async () => {
    if (selected === null) return
    const panel = panels.find((p) => p.id === selected)
    if (!panel) return

    // Unsaved boxes elsewhere stay unsaved: they are kept by panel id, and the renumbering only changes indexes.
    setDeleting(true)
    try {
      await getTrpc().panels.remove.mutate(selected)
      toast.success(`Deleted panel #${panel.panelIndex}`)
      setSelected(null)
      await onPanelsChanged()
    } catch (err) {
      reportError('Failed to delete panel', err)
    } finally {
      setDeleting(false)
    }
  }

  // Keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)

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
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          nudgeSelected(-step, 0)
        } else if (e.key === 'ArrowRight') {
          e.preventDefault()
          nudgeSelected(step, 0)
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          nudgeSelected(0, -step)
        } else if (e.key === 'ArrowDown') {
          e.preventDefault()
          nudgeSelected(0, step)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nudgeSelected/saveAllDirty are per-render closures over exactly the state listed
  }, [mode, selected, dirty, saving, bboxes, natSize, arrowNudge, panels, chapterId])

  const dirtyCount = dirty.size
  const selectedPanel = selected !== null ? panels.find((p) => p.id === selected) : undefined
  const drawing = mode !== 'idle'

  return (
    <div className={cn('flex h-full overflow-hidden rounded-xl border bg-card', side ? 'flex-row justify-center' : 'flex-col', className)}>
      <BboxToolbar
        side={side}
        mode={mode}
        arrowNudge={arrowNudge}
        faces={faces}
        panelCount={panels.length}
        characterCount={characters.length}
        selectedPanelIndex={selectedPanel?.panelIndex}
        showFaces={showFaces}
        showBoxes={showBoxes}
        deleting={deleting}
        saving={saving}
        dirtyCount={dirtyCount}
        onMode={switchMode}
        onToggleFaces={() => setShowFaces((v) => !v)}
        onToggleBoxes={() => setShowBoxes((v) => !v)}
        onDelete={() => setConfirmDelete(true)}
        onRevert={revertDirty}
        onSave={saveAllDirty}
      />

      {/* ── Image + overlay ─────────────────────────────────────── */}
      <div
        ref={scrollRef}
        data-chapter-scroll
        className={cn('custom-scrollbar relative overflow-auto bg-muted/10 p-2', side ? 'w-1/2 min-w-88 shrink-0 border-x' : 'flex-1')}
      >
        {!preview && (
          <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
            {previewError ? (
              <>
                Could not load chapter preview.{' '}
                <button type="button" className="underline" onClick={() => setPreviewAttempt((v) => v + 1)}>
                  Retry preview
                </button>
              </>
            ) : (
              <>
                <Loader2 className="size-4 animate-spin" /> Loading chapter preview…
              </>
            )}
          </div>
        )}
        <div
          ref={imgRef}
          data-chapter-image={chapterId}
          data-image-revision={preview?.revision}
          aria-label="Chapter image with panel boxes"
          className="relative w-full select-none"
          style={{
            touchAction: 'none',
            cursor: drawing ? 'crosshair' : 'default',
            aspectRatio: preview ? `${preview.width} / ${preview.height}` : undefined,
            display: preview ? undefined : 'none',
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
          {preview?.bands
            .filter((band) => band.top + band.height >= visible.top && band.top <= visible.bottom)
            .map((band) => (
              <ChapterPreviewBand key={`${preview.revision}-${band.top}`} band={band} totalHeight={preview.height} />
            ))}

          {showBoxes &&
            panels.map((panel, i) => {
              const box = bboxes[panel.id]
              if (!box) return null
              return (
                <PanelBox
                  key={panel.id}
                  index={i}
                  panelIndex={panel.panelIndex}
                  textOnly={panel.textOnly}
                  animated={!!panel.framedAnimationUrl}
                  box={box}
                  natSize={natSize}
                  selected={selected === panel.id}
                  hovered={hovered === panel.id}
                  dirty={dirty.has(panel.id)}
                  idle={mode === 'idle'}
                  drawing={drawing}
                  onPointerDown={(e, handle) => beginBoxDrag(e, panel.id, handle)}
                  onHover={(over) => setHovered((h) => (over ? panel.id : h === panel.id ? null : h))}
                />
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
                tagging.open(face as RawFace, point)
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

          {preview && panels.length === 0 && mode === 'idle' && (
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
          regionImageUrl={faceImageUrl}
          regionImageError={faceImageError}
          onRetryRegion={() => setFaceImageAttempt((value) => value + 1)}
          box={activeFace}
          natSize={natSize}
          characters={characters}
          busy={tagging.assigning}
          onPickExisting={tagging.pickExisting}
          onCreateNew={tagging.createNew}
          onUnassign={tagging.unassign}
          onClose={tagging.close}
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
            <AlertDialogTitle>Delete panel {selectedPanel?.panelIndex}?</AlertDialogTitle>
            <AlertDialogDescription>
              Remaining panels are renumbered, and every vision/narration/audio result for this panel is removed. This can&apos;t be undone.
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

function ChapterPreviewBand({ band, totalHeight }: { band: { top: number; height: number; url: string }; totalHeight: number }) {
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  return (
    <div
      data-preview-band-top={band.top}
      className="absolute inset-x-0 bg-muted/20"
      style={{ top: `${(band.top / totalHeight) * 100}%`, height: `${(band.height / totalHeight) * 100}%` }}
    >
      {failed ? (
        <div
          className="sticky top-2 z-30 flex items-center justify-center gap-2 bg-background/90 p-2 text-xs text-muted-foreground"
          role="status"
        >
          Preview could not load.
          <button
            type="button"
            className="underline"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              setFailed(false)
              setAttempt((v) => v + 1)
            }}
          >
            Retry image
          </button>
        </div>
      ) : (
        <img
          src={`${band.url}&retry=${attempt}`}
          alt={`Chapter image at row ${band.top}`}
          draggable={false}
          className="pointer-events-none absolute inset-0 h-full w-full"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  )
}
