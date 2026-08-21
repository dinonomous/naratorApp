/**
 * Self-check for `normalizedBoxToPanelBox` — the coordinate mapping behind
 * auto cast enrollment (narrator flags a name -> vision returns a head box on
 * the PANEL crop -> that box has to land in RAW-image space to be cropped).
 *
 * Run (from the repo root):
 *
 *   npx tsc main/shared/media/castBox.check.ts --outDir node_modules/.cache/castbox-check \
 *     --module commonjs --target es2022 --moduleResolution node \
 *     --esModuleInterop --skipLibCheck && node node_modules/.cache/castbox-check/castBox.check.js
 *
 * This math is silent-failure shaped in the worst way: a wrong offset or a
 * swapped axis still produces a valid crop, so it fails as a permanent
 * reference image of somebody's elbow rather than as an error.
 */
import assert from 'node:assert/strict'
import { normalizedBoxToPanelBox } from './panelGeometry'

// A panel sitting 1000px down a webtoon strip: 800x600 at (100, 1000).
const panel = { x1: 100, y1: 1000, x2: 900, y2: 1600 }

// 1. Axis order. Gemini returns [ymin, xmin, ymax, xmax] — NOT x-first. A box
//    in the top-left eighth must map to the panel's top-left, offset included.
const topLeft = normalizedBoxToPanelBox(panel, [0, 0, 125, 125])
assert.ok(topLeft)
assert.equal(topLeft.x1, 100, 'x must start at the panel x offset')
assert.equal(topLeft.y1, 1000, 'y must start at the panel y offset')
// 12.5% of 800 = 100 wide, of 600 = 75 tall. Swapped axes would give 100 tall.
assert.equal(topLeft.x2, 200)
assert.equal(topLeft.y2, 1075)

// 2. A full-extent box reproduces the panel exactly (no drift, no double offset).
const full = normalizedBoxToPanelBox(panel, [0, 0, 1000, 1000])
assert.deepEqual(full, panel)

// 3. Margin pads outward but never escapes the panel — the crop is fed straight
//    to sharp's `.extract()`, which throws on out-of-bounds rather than clamping.
const centered = normalizedBoxToPanelBox(panel, [400, 400, 600, 600], { margin: 0.25 })
assert.ok(centered)
assert.ok(centered.x1 >= panel.x1 && centered.y1 >= panel.y1)
assert.ok(centered.x2 <= panel.x2 && centered.y2 <= panel.y2)
// 20% of 800 = 160 wide; 25% margin each side = 240.
assert.equal(centered.x2 - centered.x1, 240)
const edge = normalizedBoxToPanelBox(panel, [0, 0, 100, 100], { margin: 0.5 })
assert.ok(edge)
assert.equal(edge.x1, panel.x1, 'margin must clamp at the panel edge, not go negative')
assert.equal(edge.y1, panel.y1)

// 4. Every rejection path returns null. Each of these has been observed from a
//    vision model at least once, and each would otherwise crop garbage.
assert.equal(normalizedBoxToPanelBox(panel, []), null, 'empty box')
assert.equal(normalizedBoxToPanelBox(panel, [0, 0, 100]), null, 'wrong arity')
assert.equal(normalizedBoxToPanelBox(panel, [600, 400, 400, 600]), null, 'inverted y')
assert.equal(normalizedBoxToPanelBox(panel, [400, 600, 600, 400]), null, 'inverted x')
assert.equal(normalizedBoxToPanelBox(panel, [0, 0, 0, 0]), null, 'zero area')
assert.equal(normalizedBoxToPanelBox(panel, [0, 0, 1200, 500]), null, 'out of 0-1000 range')
assert.equal(normalizedBoxToPanelBox(panel, [0, 0, NaN, 500]), null, 'NaN')
assert.equal(normalizedBoxToPanelBox({ x1: 0, y1: 0, x2: 0, y2: 0 }, [0, 0, 500, 500]), null, 'empty panel')

// 5. minPx rejects a face too small to survive the upscale to a 512px square.
//    16/1000 of 800 = 12.8px wide.
assert.equal(normalizedBoxToPanelBox(panel, [0, 0, 16, 16], { minPx: 24 }), null, 'tiny face rejected')
assert.ok(normalizedBoxToPanelBox(panel, [0, 0, 16, 16]), 'no minPx = no size rejection')
// Just over the threshold on both axes still passes (600 * 0.05 = 30px tall).
assert.ok(normalizedBoxToPanelBox(panel, [0, 0, 50, 50], { minPx: 24 }))

console.log('castBox.check.ts: all assertions passed')
