import { useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  boxSize,
  clientToNat,
  dragBox,
  normalizeBox,
  MIN_BOX_SIZE,
  type Box,
  type DragState,
  type HandleId,
  type NatSize,
} from './bboxGeometry'

/**
 * The pointer state machine over the chapter image: drag out a new box (draw
 * mode), or move / resize an existing one (select mode). It owns only the
 * gesture; what a finished gesture MEANS is the caller's, through the callbacks.
 */
export function useBboxDrag({
  imgRef,
  drawing,
  natSize,
  bboxes,
  onBoxPicked,
  onBoxChanged,
  onDrawn,
}: {
  imgRef: React.RefObject<HTMLDivElement | null>
  drawing: boolean
  natSize: NatSize
  bboxes: Record<number, Box>
  /** A box was pressed (to move or resize it). */
  onBoxPicked: (panelId: number) => void
  /** A box moved or resized to `box`. */
  onBoxChanged: (panelId: number, box: Box) => void
  /** A new box was drawn out, large enough to keep. */
  onDrawn: (box: Box) => void
}) {
  const dragRef = useRef<DragState | null>(null)
  // Set while a pointer drag actually moves, so the click that ends the drag
  // doesn't fall through to the canvas and clear the selection.
  const draggedRef = useRef(false)
  const [draft, setDraft] = useState<Box | null>(null)

  const beginDraft = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawing || !imgRef.current) return
    const start = clientToNat(e.clientX, e.clientY, imgRef.current.getBoundingClientRect(), natSize)
    dragRef.current = { kind: 'draft', start }
    draggedRef.current = false
    setDraft({ x1: start.x, y1: start.y, x2: start.x, y2: start.y })
    // Some embedded Chromium surfaces reject capture after a transient focus
    // change. The canvas still receives its own pointer events in that case.
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}
  }

  const beginBoxDrag = (e: React.PointerEvent<HTMLDivElement>, panelId: number, handle?: HandleId) => {
    e.stopPropagation()
    if (drawing || !imgRef.current) return
    const box = bboxes[panelId]
    if (!box) return
    onBoxPicked(panelId)
    const startNat = clientToNat(e.clientX, e.clientY, imgRef.current.getBoundingClientRect(), natSize)
    dragRef.current = handle
      ? { kind: 'resize', panelId, handle, origBox: box, startNat }
      : { kind: 'move', panelId, origBox: box, startNat }
    draggedRef.current = false
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || !imgRef.current) return
    draggedRef.current = true
    const cur = clientToNat(e.clientX, e.clientY, imgRef.current.getBoundingClientRect(), natSize)
    if (drag.kind === 'draft') {
      setDraft({ x1: drag.start.x, y1: drag.start.y, x2: cur.x, y2: cur.y })
      return
    }
    onBoxChanged(drag.panelId, dragBox(drag, cur, natSize))
  }

  const onPointerUp = () => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag || drag.kind !== 'draft') return
    const box = normalizeBox(draft ?? { x1: drag.start.x, y1: drag.start.y, x2: drag.start.x, y2: drag.start.y })
    setDraft(null)
    const { w, h } = boxSize(box)
    if (w >= MIN_BOX_SIZE && h >= MIN_BOX_SIZE) {
      // Draw mode stays armed so a whole chapter can be boxed without
      // re-arming the tool between panels; Esc (or Select) exits.
      if (drawing) onDrawn(box)
    } else if (draggedRef.current) {
      toast.info(`Box too small — needs at least ${MIN_BOX_SIZE}px on each side`)
    }
  }

  return { draft, setDraft, draggedRef, beginDraft, beginBoxDrag, onPointerMove, onPointerUp }
}
