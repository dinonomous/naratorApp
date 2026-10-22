import type { ScoredBox } from '../../shared/media/panelGeometry'

/**
 * The frame model's answer for one panel: its single most confident box, clamped to the crop and rounded to
 * whole pixels, as the `[x1,y1,x2,y2]` that `panels.autoTrimBbox` stores. Null when it found nothing usable.
 * Not snapped to the preset ratios: most hand frames are free-shaped, and snapping cost IoU
 * (docs/training/framing.md, v1 result). Pure, import-free at runtime (tools/checks/framePick.check.ts).
 */
export function pickFrame(boxes: ScoredBox[], width: number, height: number, minSide = 16): [number, number, number, number] | null {
  let best: ScoredBox | undefined
  for (const b of boxes) if (!best || b.conf > best.conf) best = b
  if (!best) return null
  const x1 = Math.round(Math.max(0, best.x1))
  const y1 = Math.round(Math.max(0, best.y1))
  const x2 = Math.round(Math.min(width, best.x2))
  const y2 = Math.round(Math.min(height, best.y2))
  return x2 - x1 >= minSide && y2 - y1 >= minSide ? [x1, y1, x2, y2] : null
}
