/**
 * Self-check for `pickPanels` — the chunk stage's cross-window combine. Every
 * box below is a real detection from Mafia Nanny ch37/38, where the user's
 * hand-corrected panels are the reference (tools/eval-out/chunk/).
 */
import assert from 'node:assert/strict'
import { pickPanels, type RawBox } from '../../main/shared/media/panelGeometry'

const box = (x1: number, y1: number, x2: number, y2: number, conf: number, edgeClipped = false): RawBox => ({
  x1,
  y1,
  x2,
  y2,
  conf,
  edgeClipped,
})

// 1. Seam at y=20000 (ch38). The window starting at 20000 draws the panel from
//    20060 — 60px in, so not flagged clipped — and is MORE confident (0.85) than
//    the window that saw it whole. The whole one must win: it is the taller.
const seam = pickPanels([box(76, 19935, 688, 21841, 0.81), box(76, 20060, 686, 21829, 0.85)])
assert.equal(seam.length, 1, 'one panel, not two')
assert.equal(seam[0].y1, 19935, 'the whole view, not the truncated one')

// 2. Same panel from two windows at different widths (ch37 #3): keep ONE box's
//    width. A union took the widest (741) — panels wider than their frame.
const width = pickPanels([box(185, 4542, 741, 5993, 0.78), box(184, 4552, 733, 6035, 0.8)])
assert.deepEqual(width, [{ x1: 184, y1: 4552, x2: 733, y2: 6035 }])

// 3. A panel taller than any window sees whole (ch37, ~3000px full-bleed): only
//    clipped pieces exist, and they join end to end into one panel.
const tall = pickPanels([box(0, 52995, 795, 53995, 0.77, true), box(20, 53003, 787, 56007, 0.64, true)])
assert.deepEqual(tall, [{ x1: 0, y1: 52995, x2: 795, y2: 56007 }])

// 4. A clipped piece of a panel some window DID see whole is dropped, not
//    kept as an extra strip (ch37 seam at 16000).
const piece = pickPanels([box(10, 15656, 789, 16003, 0.81, true), box(27, 15665, 775, 17464, 0.75)])
assert.equal(piece.length, 1)
assert.equal(piece[0].y2, 17464)

// 5. Neighbours that still overlap a little split the difference — no row in two panels.
const nb = pickPanels([box(0, 0, 800, 1000, 0.9), box(0, 960, 800, 2000, 0.9)])
assert.equal(nb[0].y2, nb[1].y1)
assert.equal(nb[0].y2, 980)

// 6. A clipped piece that reaches well past a short whole box extends it (ch62 p9): keep the whole box's x.
const extended = pickPanels([box(2, 16959, 800, 19232, 0.8), box(40, 18004, 760, 19518, 0.75, true)])
assert.deepEqual(extended, [{ x1: 2, y1: 16959, x2: 800, y2: 19518 }])

// 7. Two clipped pieces touching at a window boundary join into one panel (ch62 seam at 32001).
const touching = pickPanels([box(27, 31423, 800, 32001, 0.83, true), box(8, 32001, 797, 32346, 0.76, true)])
assert.deepEqual(touching, [{ x1: 27, y1: 31423, x2: 800, y2: 32346 }])

// 8. A clipped piece only extends a whole box in its own column, never a neighbour across a gutter.
const columns = pickPanels([box(0, 1500, 400, 4000, 0.8, true), box(400, 3000, 800, 4000, 0.85)])
assert.deepEqual(columns, [
  { x1: 0, y1: 1500, x2: 400, y2: 4000 },
  { x1: 400, y1: 3000, x2: 800, y2: 4000 },
])

// 9. A 1px border overshoot between columns is not a shared column.
const jitter = pickPanels([box(0, 1500, 400, 4000, 0.8, true), box(399, 3000, 800, 4000, 0.85)])
assert.deepEqual(jitter, [
  { x1: 0, y1: 1500, x2: 400, y2: 4000 },
  { x1: 399, y1: 3000, x2: 800, y2: 4000 },
])

// 10. Two side-by-side tall panels split at the same window seam join into one piece per column.
const seamColumns = pickPanels([
  box(0, 1500, 400, 2000, 0.8, true),
  box(400, 1500, 800, 2000, 0.8, true),
  box(0, 2000, 400, 2500, 0.8, true),
  box(400, 2000, 800, 2500, 0.8, true),
])
assert.deepEqual(seamColumns, [
  { x1: 0, y1: 1500, x2: 400, y2: 2500 },
  { x1: 400, y1: 1500, x2: 800, y2: 2500 },
])

// 11. Same-column panels trim their overlap even when a right-column panel sits between them in y order.
const trim = pickPanels([box(0, 1000, 400, 2000, 0.9), box(400, 1500, 800, 2500, 0.9), box(0, 1950, 400, 3000, 0.9)])
assert.deepEqual(trim, [
  { x1: 0, y1: 1000, x2: 400, y2: 1975 },
  { x1: 400, y1: 1500, x2: 800, y2: 2500 },
  { x1: 0, y1: 1975, x2: 400, y2: 3000 },
])

// 12. A 1px neighbour column does not block a clipped piece from extending its own panel.
const extendJitter = pickPanels([box(0, 3000, 400, 4000, 0.85), box(0, 1500, 400, 4000, 0.8, true), box(399, 1600, 800, 2500, 0.85)])
assert.deepEqual(extendJitter, [
  { x1: 0, y1: 1500, x2: 400, y2: 4000 },
  { x1: 399, y1: 1600, x2: 800, y2: 2500 },
])

// 13. A neighbour column overlapping the host's width (but not the narrow piece's x) blocks the extension.
const hostBlocked = pickPanels([box(0, 3000, 800, 4000, 0.85), box(0, 1500, 400, 4000, 0.8, true), box(500, 1600, 800, 2500, 0.85)])
assert.deepEqual(hostBlocked, [
  { x1: 500, y1: 1600, x2: 800, y2: 2500 },
  { x1: 0, y1: 3000, x2: 800, y2: 4000 },
])

console.log('pickPanels.check: ok')
