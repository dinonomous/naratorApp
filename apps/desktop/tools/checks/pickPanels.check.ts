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

console.log('pickPanels.check: ok')
