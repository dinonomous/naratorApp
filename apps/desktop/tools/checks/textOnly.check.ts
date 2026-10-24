/**
 * Pins the text-only panel path: the gate (main/shared/media/textOnlyPanel.ts) that decides a panel
 * is only lettering, and the pure half of the OCR that reads it (main/ml/ocrDecode.ts). A wrong gate
 * hides drawn art from the vision model; a wrong decode puts garbage in the narrator's facts.
 */
import assert from 'node:assert/strict'
import { isTextOnlyPanel } from '../../main/shared/media/textOnlyPanel'
import { OCR_CHARS, ctcDecode, joinLines, mergeIntoLines, unclip } from '../../main/ml/ocrDecode'

/** A W x H RGB panel filled with `bg`, with `paint` rectangles of another grey on top. */
function panel(W: number, H: number, bg: number, paint: { x1: number; y1: number; x2: number; y2: number; v: number | number[] }[] = []) {
  const data = new Uint8Array(W * H * 3).fill(bg)
  for (const r of paint)
    for (let y = r.y1; y < r.y2; y++)
      for (let x = r.x1; x < r.x2; x++) data.set(typeof r.v === 'number' ? [r.v, r.v, r.v] : r.v, (y * W + x) * 3)
  return { data, width: W, height: H, channels: 3 }
}
const bubble = { x1: 60, y1: 40, x2: 140, y2: 100 }

// A lone bubble on white: low coverage, flat outside. Its outline pokes out of the box and must not matter.
{
  const img = panel(200, 200, 255, [{ x1: 56, y1: 36, x2: 144, y2: 40, v: 0 }])
  assert.equal(isTextOnlyPanel(img, 0, [bubble]), true)
  // The same panel with a face is a drawn panel, whatever the background.
  assert.equal(isTextOnlyPanel(img, 1, [bubble]), false)
  // No text box at all: nothing to read.
  assert.equal(isTextOnlyPanel(img, 0, []), false)
}

// The same bubble over art (half the outside is a different tone): the vision model's.
assert.equal(isTextOnlyPanel(panel(200, 200, 255, [{ x1: 0, y1: 110, x2: 200, y2: 200, v: 90 }]), 0, [bubble]), false)

// Real misses this rule was tuned on. A black figure on a dark red wash is flat in luma, not in colour:
assert.equal(isTextOnlyPanel(panel(200, 200, 0, [{ x1: 0, y1: 0, x2: 200, y2: 120, v: [90, 0, 0] }]), 0, [bubble]), false)
// and a bubble at the top plus one at the bottom of a drawn panel leave a band of art between them.
assert.equal(
  isTextOnlyPanel(panel(200, 200, 255, [{ x1: 0, y1: 50, x2: 200, y2: 150, v: 90 }]), 0, [
    { x1: 0, y1: 0, x2: 200, y2: 40 },
    { x1: 0, y1: 160, x2: 200, y2: 200 },
  ]),
  false,
)

// Caption text laid over painted art (the real miss: 0.32 coverage, nothing flat). No band left for a drawing.
{
  const art = panel(800, 260, 40, [
    { x1: 0, y1: 0, x2: 800, y2: 130, v: [30, 60, 160] },
    { x1: 400, y1: 0, x2: 800, y2: 260, v: 200 },
  ])
  assert.equal(isTextOnlyPanel(art, 0, [{ x1: 92, y1: 72, x2: 715, y2: 179 }]), true)
  // The same strip of text at the top of a TALL painted panel leaves room for a drawing below it.
  const tall = panel(800, 1100, 40, [
    { x1: 0, y1: 0, x2: 800, y2: 500, v: [30, 60, 160] },
    { x1: 400, y1: 0, x2: 800, y2: 1100, v: 200 },
  ])
  assert.equal(isTextOnlyPanel(tall, 0, [{ x1: 92, y1: 72, x2: 715, y2: 179 }]), false)
  // And text down one side of a painted panel leaves room beside it.
  assert.equal(isTextOnlyPanel(art, 0, [{ x1: 20, y1: 20, x2: 300, y2: 240 }]), false)
}

// CTC: repeats collapse, a blank between repeats keeps both letters, class 0 is never a character.
{
  const C = OCR_CHARS.length + 1
  assert.equal(C, 438, 'en_PP-OCRv5_mobile_rec emits 438 classes: blank + its 436 characters + space')
  const cls = (ch: string) => OCR_CHARS.indexOf(ch) + 1
  const seq = [cls('I'), cls('I'), 0, cls('T'), cls("'"), cls('S'), 0, cls(' '), cls('O'), 0, cls('O'), cls('O')]
  const data = new Float32Array(seq.length * C).fill(0.001)
  seq.forEach((c, step) => (data[step * C + c] = 0.9))
  const out = ctcDecode(data, seq.length, C)
  assert.equal(out.text, "IT'S OO")
  assert.ok(Math.abs(out.confidence - 0.9) < 1e-6)
  assert.deepEqual(
    ctcDecode(
      new Float32Array(3 * C).fill(0).map((_, i) => (i % C === 0 ? 1 : 0)),
      3,
      C,
    ),
    { text: '', confidence: 0 },
  )
}

// unclip grows by area*1.2/perimeter and stays inside the image.
assert.deepEqual(unclip({ x1: 100, y1: 50, x2: 300, y2: 60 }, 1000, 1000), { x1: 94, y1: 44, x2: 306, y2: 66 })
assert.deepEqual(unclip({ x1: 2, y1: 2, x2: 202, y2: 12 }, 205, 14), { x1: 0, y1: 0, x2: 205, y2: 14 })

// The detector's word-sized pieces become lines: same row and close together join, a far piece or another row does not.
assert.deepEqual(
  mergeIntoLines([
    { x1: 335, y1: 81, x2: 664, y2: 122 }, // "HUNDREDS OF", given out of order
    { x1: 128, y1: 81, x2: 286, y2: 122 }, // "TO KILL"
    { x1: 108, y1: 172, x2: 389, y2: 209 }, // the next row
    { x1: 900, y1: 85, x2: 960, y2: 120 }, // same row, far away: another bubble
  ]),
  [
    { x1: 108, y1: 172, x2: 389, y2: 209 },
    { x1: 128, y1: 81, x2: 664, y2: 122 },
    { x1: 900, y1: 85, x2: 960, y2: 120 },
  ],
)

// Reading order: a bubble is read whole before the next; inside it top to bottom, a split row left to right.
{
  const line = (text: string, x1: number, y1: number, x2: number, y2: number) => ({ text, confidence: 1, box: { x1, y1, x2, y2 } })
  const lines = [
    line('DOING.', 20, 60, 90, 80),
    line('RIGHT', 220, 12, 290, 32),
    line('JUST', 60, 10, 90, 30),
    line("IT'S", 20, 12, 55, 32),
  ]
  const anchors = [
    { x1: 200, y1: 0, x2: 300, y2: 100 },
    { x1: 0, y1: 5, x2: 100, y2: 100 },
  ]
  assert.equal(joinLines(lines, anchors), "RIGHT IT'S JUST DOING.")
  assert.equal(joinLines(lines), "IT'S JUST RIGHT DOING.")
}

console.log('textOnly.check ok')
