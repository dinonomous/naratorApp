/**
 * Self-check for chunking/combine.ts: the panel detector's decode and cross-window combine
 * (docs/plans/desktop/13-panel-detector-integration.md). A typecheck cannot see the failures this pins: one panel
 * coming out twice because two windows both saw it, a union box wider than its frame, a nested sub-box winning
 * because it sits farther from an edge, a cut-window piece surviving as a fake panel, and a tall panel cut in every
 * window leaving a silent hole in the chapter.
 */
import assert from 'node:assert/strict'
import {
  combineWindows,
  decodeYolox,
  findHoles,
  joinPieces,
  refillWindows,
  yoloxInputScale,
  type ChunkCombineConfig,
  type DetectWindow,
} from '../../main/features/chunking/combine'

const cfg: ChunkCombineConfig = { edgeMargin: 10, dupIou: 0.6, containFrac: 0.85, pick: 'central', minPanelHeight: 100, minGap: 300 }
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`)
const sb = (x1: number, y1: number, x2: number, y2: number, conf: number) => ({ x1, y1, x2, y2, conf })
/** A window from y0 to y1 whose boxes are given in GLOBAL rows (the builder subtracts y0, as the worker would). */
const win = (y0: number, y1: number, imgH: number, boxes: [number, number, number, number, number][]): DetectWindow => ({
  y0,
  y1,
  imgTopEdge: y0 === 0,
  imgBottomEdge: y1 === imgH,
  boxes: boxes.map(([x1, a, x2, b, c]) => sb(x1, a - y0, x2, b - y0, c)),
})

// 1. The same panel in two windows -> ONE box, from the window where it sits more centrally (A: 700 from its cut,
//    B: 500), even though B is the more confident one.
{
  const A = win(0, 4000, 10000, [[20, 2500, 780, 3300, 0.8]])
  const B = win(2000, 6000, 10000, [[20, 2502, 780, 3298, 0.9]])
  const { panels } = combineWindows([A, B], 800, 10000, cfg)
  assert.deepEqual(panels, [{ x1: 20, y1: 2500, x2: 780, y2: 3300 }])
}

// 2. Near-identical boxes under each pick rule.
{
  const ws = [win(0, 4000, 10000, [[20, 2500, 780, 3300, 0.7]]), win(2000, 6000, 10000, [[20, 2502, 780, 3298, 0.9]])]
  const run = (pick: ChunkCombineConfig['pick']) => combineWindows(ws, 800, 10000, { ...cfg, pick }).panels
  assert.deepEqual(run('central'), [{ x1: 20, y1: 2500, x2: 780, y2: 3300 }])
  assert.deepEqual(run('score'), [{ x1: 20, y1: 2502, x2: 780, y2: 3298 }])
  const [w] = run('weighted')
  near(w.y1, (2500 * 0.7 + 2502 * 0.9) / 1.6)
  near(w.y2, (3300 * 0.7 + 3298 * 0.9) / 1.6)
  assert.equal(run('weighted').length, 1)
}

// 3. A nested sub-box is dropped even though it is farther from the cut edge (and more confident) than its parent.
{
  const W = win(0, 4000, 10000, [
    [20, 3000, 780, 3800, 0.8],
    [100, 3100, 700, 3500, 0.95],
  ])
  assert.deepEqual(combineWindows([W], 800, 10000, cfg).panels, [{ x1: 20, y1: 3000, x2: 780, y2: 3800 }])
}

// 4. Cut-edge partials are dropped (kept as pieces); boxes at the image's own top and bottom are kept.
{
  const H = 8000
  const ws = [
    win(0, 4000, H, [
      [0, 0, 800, 800, 0.9], // image top: kept even though it touches the window top
      [0, 3900, 800, 4000, 0.7], // cut bottom: piece
    ]),
    win(4000, 8000, H, [
      [0, 4000, 800, 4300, 0.7], // cut top: piece
      [0, 7300, 800, 8000, 0.9], // image bottom: kept
    ]),
  ]
  const { panels, pieces } = combineWindows(ws, 800, H, cfg)
  assert.deepEqual(panels, [
    { x1: 0, y1: 0, x2: 800, y2: 800 },
    { x1: 0, y1: 7300, x2: 800, y2: 8000 },
  ])
  assert.equal(pieces.length, 2)
  // One px outside the margin is a panel; the margin edge itself (distance 10) is too.
  const edge = combineWindows([win(2000, 6000, 10000, [[0, 2010, 800, 2900, 0.9]])], 800, 10000, cfg)
  assert.equal(edge.panels.length, 1)
  assert.equal(combineWindows([win(2000, 6000, 10000, [[0, 2009, 800, 2900, 0.9]])], 800, 10000, cfg).panels.length, 0)
}

// 5. Neighbours overlapping 3px share the difference at the midpoint; the result is also clamped and min-height filtered.
{
  const W = win(0, 4000, 10000, [
    [100, 100, 700, 1000, 0.9],
    [100, 997, 700, 1900, 0.9],
    [100, 2000, 700, 2050, 0.9], // 50 tall: under minPanelHeight
    [-5, 2200, 810, 3000, 0.9], // overshoots the image sides
  ])
  const { panels } = combineWindows([W], 800, 10000, cfg)
  assert.equal(panels.length, 3)
  assert.equal(panels[0].y2, panels[1].y1)
  assert.ok(panels[0].y2 >= 997 && panels[0].y2 <= 1000)
  assert.equal(panels[2].x1, 0)
  assert.equal(panels[2].x2, 800)
}

// 6. A 2600px panel (B) cut in EVERY window leaves a hole; findHoles sees it, refillWindows centres a window on it,
//    and a second combine over all windows brings the panel back.
{
  const H = 6000
  const ws = [
    win(0, 4000, H, [
      [0, 0, 800, 1400, 0.9], // A
      [0, 1500, 800, 4000, 0.6], // B cut at the bottom
    ]),
    win(2000, 6000, H, [
      [0, 2000, 800, 4100, 0.6], // B cut at the top
      [0, 4200, 800, 5800, 0.9], // C
    ]),
    win(4000, 6000, H, [[0, 4200, 800, 5800, 0.9]]), // C again
  ]
  const first = combineWindows(ws, 800, H, cfg)
  assert.deepEqual(
    first.panels.map((p) => [p.y1, p.y2]),
    [
      [0, 1400],
      [4200, 5800],
    ],
  )
  const holes = findHoles(first.panels, () => false, H, cfg.minGap)
  assert.deepEqual(holes, [[1400, 4200]])
  const refill = refillWindows(holes, H, 4000)
  assert.deepEqual(refill, [[800, 4800]])
  const [r0, r1] = refill[0]
  const second = combineWindows([...ws, win(r0, r1, H, [[0, 1500, 800, 4100, 0.85]])], 800, H, cfg)
  assert.deepEqual(
    second.panels.map((p) => [p.y1, p.y2]),
    [
      [0, 1400],
      [1500, 4100],
      [4200, 5800],
    ],
  )
  // Refill windows clamp to the image, and are shorter only when the image is.
  assert.deepEqual(refillWindows([[0, 400]], 10000, 4000), [[0, 4000]])
  assert.deepEqual(refillWindows([[9600, 10000]], 10000, 4000), [[6000, 10000]])
  assert.deepEqual(refillWindows([[100, 900]], 1500, 4000), [[0, 1500]])
}

// 7. A 4500px panel is a piece in every window -> the pieces join end to end into one panel (the first piece's x),
//    while a piece overlapping a kept panel is dropped instead of joined.
{
  const H = 9000
  const ws = [
    win(0, 4000, H, [[0, 1000, 795, 4000, 0.8]]),
    win(2000, 6000, H, [[20, 2000, 787, 5500, 0.7]]),
    win(4000, 8000, H, [
      [20, 4000, 787, 5500, 0.7],
      [30, 6200, 770, 7000, 0.9], // Q, whole
    ]),
    win(6000, 9000, H, [[30, 6000, 770, 7000, 0.6]]), // top-cut piece of Q
  ]
  const { panels, pieces } = combineWindows(ws, 800, H, cfg)
  assert.deepEqual(panels, [{ x1: 30, y1: 6200, x2: 770, y2: 7000 }])
  assert.deepEqual(joinPieces(pieces, panels), [{ x1: 0, y1: 1000, x2: 795, y2: 5500 }])
}

// 8. Holes: a blank gutter costs no inference; content in a gap does; a gap under minGap never counts.
{
  const A = { x1: 0, y1: 0, x2: 800, y2: 1000 }
  const B = { x1: 0, y1: 1600, x2: 800, y2: 2600 }
  assert.deepEqual(
    findHoles([A, B], () => true, 2600, 300),
    [],
  )
  assert.deepEqual(
    findHoles([A, B], (y) => !(y >= 1100 && y < 1130), 2600, 300),
    [],
    '30/600 rows of content is under 10%',
  )
  assert.deepEqual(
    findHoles([A, B], (y) => !(y >= 1100 && y < 1300), 2600, 300),
    [[1000, 1600]],
  )
  assert.deepEqual(
    findHoles([A, { ...B, y1: 1200 }], () => false, 2600, 300),
    [],
    '200px gap < minGap',
  )
  assert.deepEqual(
    findHoles([A], () => false, 2600, 300),
    [[1000, 2600]],
    'a hole after the last panel',
  )
  assert.deepEqual(
    findHoles([], () => false, 2600, 300),
    [[0, 2600]],
  )
}

// 9. Input scale: an 800x4000 window fills the 256x1280 input exactly; the short last window is padded at the
//    bottom (and scale still follows the width); a wider strip gets a smaller scale.
{
  const r = yoloxInputScale(800, 4000, 256, 1280)
  assert.equal(r, 0.32)
  assert.deepEqual([Math.round(800 * r), Math.round(4000 * r)], [256, 1280])
  const last = yoloxInputScale(800, 1500, 256, 1280)
  assert.equal(last, 0.32)
  assert.equal(1280 - Math.round(1500 * last), 800, 'padding rows at the bottom')
  assert.equal(yoloxInputScale(1000, 4000, 256, 1280), 0.256)
  assert.equal(yoloxInputScale(800, 6000, 256, 1280), 1280 / 6000, 'height binds on a taller-than-expected window')
}

// 10. decodeYolox: score = obj*cls against the threshold (>= keeps), coords divided by r.
{
  const data = new Float32Array([
    128,
    640,
    64,
    320,
    0.5,
    0.5, // 0.25 exactly: kept at conf 0.25
    128,
    640,
    64,
    320,
    0.5,
    0.4999, // just under
    100,
    100,
    20,
    40,
    1,
    1,
  ])
  const out = decodeYolox({ data, dims: [1, 3, 6] }, 0.32, 0.25)
  assert.equal(out.length, 2)
  near(out[0].x1, 300)
  near(out[0].x2, 500)
  near(out[0].y1, 1500)
  near(out[0].y2, 2500)
  assert.equal(out[0].conf, 0.25)
  near(out[1].x1, 90 / 0.32)
  near(out[1].y2, 120 / 0.32)
  assert.equal(decodeYolox({ data, dims: [1, 3, 6] }, 0.32, 0.2501).length, 1)
}

console.log('panelCombine.check ok')
