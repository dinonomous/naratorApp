/**
 * Self-check for `moveCropBox`: a panel box fix moves the hand labels (speaker, text) onto the same pixels of the new
 * crop instead of deleting them, and drops a label once half of it has left the crop.
 */
import assert from 'node:assert/strict'
import { moveCropBox } from '../../main/shared/media/panelGeometry'

const from = { x1: 100, y1: 1000, x2: 900, y2: 2000 }

// Same crop: unchanged.
assert.deepEqual(moveCropBox({ x1: 10, y1: 20, x2: 110, y2: 120 }, from, from, 0.5), { x1: 10, y1: 20, x2: 110, y2: 120 })

// Top edge moved down 50 px: the box is 50 px higher in the new crop's frame, same chapter pixels.
const down = { x1: 100, y1: 1050, x2: 900, y2: 2000 }
assert.deepEqual(moveCropBox({ x1: 10, y1: 200, x2: 110, y2: 300 }, from, down, 0.5), { x1: 10, y1: 150, x2: 110, y2: 250 })

// Crop grew 30 px to the left: boxes shift right.
const wider = { x1: 70, y1: 1000, x2: 900, y2: 2000 }
assert.deepEqual(moveCropBox({ x1: 0, y1: 0, x2: 50, y2: 50 }, from, wider, 0.5), { x1: 30, y1: 0, x2: 80, y2: 50 })

// Cut by the new edge: 60 % still inside is clamped and kept, 40 % inside is dropped.
const cut = { x1: 100, y1: 1040, x2: 900, y2: 2000 }
assert.deepEqual(moveCropBox({ x1: 0, y1: 0, x2: 100, y2: 100 }, from, cut, 0.5), { x1: 0, y1: 0, x2: 100, y2: 60 })
assert.equal(moveCropBox({ x1: 0, y1: 0, x2: 100, y2: 100 }, from, { ...cut, y1: 1060 }, 0.5), null)

// Fully outside, and a degenerate box: dropped.
assert.equal(moveCropBox({ x1: 0, y1: 0, x2: 100, y2: 100 }, from, { x1: 100, y1: 1500, x2: 900, y2: 2000 }, 0.5), null)
assert.equal(moveCropBox({ x1: 5, y1: 5, x2: 5, y2: 50 }, from, from, 0.5), null)

console.log('moveCropBox.check: ok')
