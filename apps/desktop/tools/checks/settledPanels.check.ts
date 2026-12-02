import assert from 'node:assert/strict'
import { pickPanels, settledPanels, type Box, type RawBox } from '../../main/shared/media/panelGeometry'

// The chunk stage frames a panel as soon as `settledPanels` says its box is final, while the scan goes on. This
// simulates scans the way chunk.ts's slidingWindowDetect makes boxes (4000 px windows, 2000 px stride, a box within
// 24 px of a window edge is a clipped piece) and checks that every panel settled mid-scan comes out of the final
// pickPanels unchanged. A wrong verdict would only waste a frame pass (the stage uses exact box matches), but the
// gain depends on it holding.

const WINDOW = 4000
const STRIDE = 2000
const EDGE = 24
const MIN_H = 50

let seed = 1
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
const int = (a: number, b: number) => Math.floor(a + rand() * (b - a + 1))

function chapter(): { height: number; panels: Box[] } {
  const panels: Box[] = []
  let y = int(0, 300)
  while (panels.length < int(10, 70)) {
    // mostly gaps, sometimes touching or overlapping neighbours, sometimes taller than a window
    const h = rand() < 0.1 ? int(4200, 9000) : int(150, 3500)
    const x1 = int(0, 120)
    panels.push({ x1, y1: y, x2: int(600, 800), y2: y + h })
    y += h + (rand() < 0.15 ? -int(0, 60) : rand() < 0.1 ? 0 : int(20, 900))
  }
  return { height: y + int(0, 400), panels }
}

/** What one window's detector returns: each panel it sees, clipped and jittered, plus the odd spurious box. */
function windowBoxes(panels: Box[], top: number, height: number): RawBox[] {
  const bottom = Math.min(top + WINDOW, height)
  const out: RawBox[] = []
  const add = (b: Box) => {
    const y1 = Math.max(top, b.y1 + int(-8, 8))
    const y2 = Math.min(bottom, b.y2 + int(-8, 8))
    if (y2 - y1 < MIN_H) return
    const clippedTop = y1 - top <= EDGE && top > 0
    const clippedBot = bottom - y2 <= EDGE && bottom < height
    out.push({ x1: b.x1 + int(-3, 3), y1, x2: b.x2 + int(-3, 3), y2, conf: rand(), edgeClipped: clippedTop || clippedBot })
  }
  for (const p of panels) if (p.y2 > top && p.y1 < bottom) add(p)
  if (rand() < 0.3) {
    const y1 = int(top, bottom - 200)
    add({ x1: 50, y1, x2: 400, y2: y1 + int(60, 600) })
  }
  return out
}

let settledTotal = 0
let panelsTotal = 0
for (let run = 0; run < 3000; run++) {
  const { height, panels } = chapter()
  const boxes: RawBox[] = []
  const early: Box[] = []
  for (let top = 0; top < height; top += STRIDE) {
    boxes.push(...windowBoxes(panels, top, height))
    if (top + WINDOW >= height) break
    early.push(...settledPanels(boxes, top + STRIDE))
  }
  const final = pickPanels(boxes)
  const key = (b: Box) => `${b.x1},${b.y1},${b.x2},${b.y2}`
  const finalKeys = new Set(final.map(key))
  for (const b of early) assert.ok(finalKeys.has(key(b)), `run ${run}: settled ${key(b)} changed by the end of the scan`)
  settledTotal += new Set(early.map(key)).size
  panelsTotal += final.length
}
// The point of it: most panels are framed during the scan, not after it.
const share = settledTotal / panelsTotal
assert.ok(share > 0.6, `only ${(share * 100).toFixed(0)}% of panels settled before the scan ended`)

// Overlapping neighbours split the overlap (y2 === next.y1): neither is settled while the next may still change.
const split: RawBox[] = [
  { x1: 0, y1: 0, x2: 800, y2: 1000, conf: 1, edgeClipped: false },
  { x1: 0, y1: 900, x2: 800, y2: 1800, conf: 1, edgeClipped: false },
]
assert.equal(pickPanels(split)[0].y2, pickPanels(split)[1].y1)
assert.deepEqual(settledPanels(split, 1500), [])

console.log(`settledPanels.check: ok (${(share * 100).toFixed(0)}% of panels settled mid-scan, 3000 scans)`)
