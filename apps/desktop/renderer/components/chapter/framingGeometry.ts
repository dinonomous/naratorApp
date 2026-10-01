import { boxSize, pct, type Box, type HandleId, type NatSize } from './bboxGeometry'

/** Pure geometry for the framing editor (FramingEditor.tsx): the ratio presets and the box maths around them. */

export type Preset = { key: string; label: string; ratio: number; digit: string }

/** Matches OUT_W/OUT_H (main/features/video/kenBurnsGeometry.ts) plus the common vertical-video shapes. */
export const PRESETS: Preset[] = [
  { key: '16:9', label: '16:9', ratio: 16 / 9, digit: '1' },
  { key: '4:5', label: '4:5', ratio: 4 / 5, digit: '2' },
  { key: '1:1', label: '1:1', ratio: 1, digit: '3' },
  { key: '9:16', label: '9:16', ratio: 9 / 16, digit: '4' },
]

/** How close a freely-resized box's ratio must be to a preset before it snaps. */
const SNAP_TOLERANCE = 0.03

/** The largest box of `ratio` centered in `nat` — the prefill for a panel with no rect yet. */
export function centeredBox(nat: NatSize, ratio: number): Box {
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
export function nearestPreset(box: Box): Preset | null {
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
export function applyRatio(box: Box, handle: HandleId, ratio: number): Box {
  const { w } = boxSize(box)
  const targetH = w / ratio
  const next = { ...box }
  if (handle === 'tl' || handle === 'tr') next.y1 = box.y2 - targetH
  else next.y2 = box.y1 + targetH
  return next
}

/** Absolute-position style for a box inside its panel, as fractions of the panel. */
export function boxStyle(b: Box, nat: NatSize) {
  return { left: pct(b.x1, nat.w), top: pct(b.y1, nat.h), width: pct(b.x2 - b.x1, nat.w), height: pct(b.y2 - b.y1, nat.h) }
}
