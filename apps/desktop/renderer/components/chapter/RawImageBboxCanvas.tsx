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
import { FaceBoxOverlay, type Face } from '@/components/FaceBoxOverlay'
import { FaceTagMenu } from './FaceTagMenu'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { nudgeBox, normalizeBox, type Box, type NatSize } from './bboxGeometry'
import { BboxToolbar, type Mode } from './BboxToolbar'
import { DraftRect, PanelBox } from './BboxOverlays'
import { useBboxDrag } from './useBboxDrag'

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

function putBbox(panelId: number, box: Box) {
  const n = normalizeBox(box)
  return getTrpc().panels.updateBbox.mutate({
    panelId,
    bbox: { x1: Math.round(n.x1), y1: Math.round(n.y1), x2: Math.round(n.x2), y2: Math.round(n.y2) },
  })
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
      .catch((err) => reportError('Could not load the chapter preview', err))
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
      setSelected(result.panelId)
      await onPanelsChanged()
    } catch (err) {
      toast.error('Failed to add panel', { description: String(err) })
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nudgeSelected/saveAllDirty are per-render closures over exactly the state listed
  }, [mode, selected, dirty, saving, bboxes, natSize, arrowNudge])

  const dirtyCount = dirty.size
  const selectedPanel = selected !== null ? panels.find((p) => p.id === selected) : undefined
  const drawing = mode !== 'idle'

  return (
    <div
      className={cn(
        'flex h-full overflow-hidden rounded-xl border bg-card',
        side ? 'flex-row justify-center' : 'flex-col',
        className,
      )}
    >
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
              return (
                <PanelBox
                  key={panel.id}
                  index={i}
                  panelIndex={panel.panelIndex}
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
