import { useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import type { Box } from '~/features/labelling/speakers'
import { MIN_DRAWN } from './devTools'

/**
 * Drag-to-draw a box in the panel crop's own pixels, the space every label is stored in. `layer` goes inside the
 * card's positioned image wrapper; while armed it sits above every box, so a drag that starts on one still draws.
 * One draw per arming: `onBox` gets the box (stray clicks below MIN_DRAWN are dropped) and the layer disarms.
 */
export function useDrawBox<K extends string>(
  panelWidth: number,
  panelHeight: number,
  onBox: (box: Box, kind: K) => void,
  rotationTurns = 0,
) {
  const [armed, setArmed] = useState<K | null>(null)
  const [draft, setDraft] = useState<Box | null>(null)
  const from = useRef<{ x: number; y: number } | null>(null)

  const point = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    // The layer sits inside the rotation-preview wrapper (combined labelling pass); invert its quarter turn.
    const turns = ((rotationTurns % 4) + 4) % 4
    const dx = e.clientX - (r.left + r.width / 2)
    const dy = e.clientY - (r.top + r.height / 2)
    let lx = dx
    let ly = dy
    let w = r.width
    let h = r.height
    if (turns === 1) {
      lx = dy
      ly = -dx
      w = r.height
      h = r.width
    } else if (turns === 2) {
      lx = -dx
      ly = -dy
    } else if (turns === 3) {
      lx = -dy
      ly = dx
      w = r.height
      h = r.width
    }
    const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, Math.round(v)))
    return {
      x: clamp(((lx + w / 2) / w) * panelWidth, panelWidth),
      y: clamp(((ly + h / 2) / h) * panelHeight, panelHeight),
    }
  }

  const finish = () => {
    const box = draft
    const kind = armed
    from.current = null
    setDraft(null)
    setArmed(null)
    if (box && kind && box.x2 - box.x1 >= MIN_DRAWN && box.y2 - box.y1 >= MIN_DRAWN) onBox(box, kind)
  }

  const layer = (colour: string) =>
    armed && (
      <div
        className="absolute inset-0 z-10 cursor-crosshair touch-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          from.current = point(e)
        }}
        onPointerMove={(e) => {
          const a = from.current
          if (!a) return
          const b = point(e)
          setDraft({ x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) })
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
      >
        {draft && (
          <div
            className={cn('absolute border-2 border-dashed', colour)}
            style={{
              left: `${(draft.x1 / panelWidth) * 100}%`,
              top: `${(draft.y1 / panelHeight) * 100}%`,
              width: `${((draft.x2 - draft.x1) / panelWidth) * 100}%`,
              height: `${((draft.y2 - draft.y1) / panelHeight) * 100}%`,
            }}
          />
        )}
      </div>
    )

  return { armed, arm: setArmed, layer }
}
