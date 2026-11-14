// The editor's box drag math, split out of RawImageBboxCanvas so it can be pinned: a move keeps the box's size,
// a corner resize moves only its own edges, and nothing ever leaves the image.
import assert from 'node:assert/strict'
import { MIN_BOX_SIZE, dragBox, nudgeBox, type Box } from '../../renderer/components/chapter/canvas/bboxGeometry'
import { applyRatio, centeredBox, nearestPreset } from '../../renderer/components/chapter/framing/framingGeometry'

const nat = { w: 1000, h: 4000 }
const orig: Box = { x1: 100, y1: 200, x2: 300, y2: 500 }
const start = { x: 150, y: 250 }

const move = (to: { x: number; y: number }) => dragBox({ kind: 'move', panelId: 1, origBox: orig, startNat: start }, to, nat)
assert.deepEqual(move({ x: 170, y: 290 }), { x1: 120, y1: 240, x2: 320, y2: 540 })
// A move past the right edge clamps each edge separately (the box is allowed to squash against the border).
assert.deepEqual(move({ x: 5000, y: 250 }), { x1: 1000, y1: 200, x2: 1000, y2: 500 })
assert.deepEqual(move({ x: -5000, y: -5000 }), { x1: 0, y1: 0, x2: 0, y2: 0 })

const resize = (handle: 'tl' | 'tr' | 'bl' | 'br') =>
  dragBox({ kind: 'resize', panelId: 1, handle, origBox: orig, startNat: start }, { x: 160, y: 270 }, nat)
assert.deepEqual(resize('tl'), { x1: 110, y1: 220, x2: 300, y2: 500 })
assert.deepEqual(resize('tr'), { x1: 100, y1: 220, x2: 310, y2: 500 })
assert.deepEqual(resize('bl'), { x1: 110, y1: 200, x2: 300, y2: 520 })
assert.deepEqual(resize('br'), { x1: 100, y1: 200, x2: 310, y2: 520 })
// A corner dragged past the opposite one stops MIN_BOX_SIZE short of it instead of flipping the box.
const far = dragBox({ kind: 'resize', panelId: 1, handle: 'br', origBox: orig, startNat: start }, { x: -1000, y: -1000 }, nat)
assert.deepEqual(far, { x1: 100, y1: 200, x2: 100 + MIN_BOX_SIZE, y2: 200 + MIN_BOX_SIZE })

assert.deepEqual(nudgeBox(orig, 1, -1, nat), { x1: 101, y1: 199, x2: 301, y2: 499 })
assert.deepEqual(nudgeBox({ x1: 0, y1: 0, x2: 10, y2: 10 }, -5, -5, nat), { x1: 0, y1: 0, x2: 5, y2: 5 })
// Framing editor: the prefill is the largest centred box of the ratio, and a free resize snaps to a preset only when close.
assert.deepEqual(centeredBox({ w: 1000, h: 4000 }, 1), { x1: 0, y1: 1500, x2: 1000, y2: 2500 })
const wide = centeredBox({ w: 1600, h: 400 }, 16 / 9) // too short for full width: height wins
assert.ok(Math.abs(wide.x2 - wide.x1 - 400 * (16 / 9)) < 1e-9 && wide.y1 === 0 && wide.y2 === 400)
assert.equal(nearestPreset({ x1: 0, y1: 0, x2: 1600, y2: 900 })?.key, '16:9')
assert.equal(nearestPreset({ x1: 0, y1: 0, x2: 1000, y2: 1010 })?.key, '1:1')
assert.equal(nearestPreset({ x1: 0, y1: 0, x2: 1000, y2: 700 }), null, 'a ratio near no preset stays free')
assert.deepEqual(applyRatio({ x1: 0, y1: 0, x2: 100, y2: 40 }, 'br', 1), { x1: 0, y1: 0, x2: 100, y2: 100 })
assert.deepEqual(applyRatio({ x1: 0, y1: 60, x2: 100, y2: 100 }, 'tl', 1), { x1: 0, y1: 0, x2: 100, y2: 100 })
console.log('bboxGeometry.check.ts: all assertions passed')
