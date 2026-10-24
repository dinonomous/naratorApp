import assert from 'node:assert/strict'
import { textMask, type TextMaskBox } from '../../main/features/cleaning/textMask'

const W = 100
const H = 70
const at = (mask: Uint8Array, x: number, y: number) => mask[y * W + x]
const box = (x1: number, y1: number, x2: number, y2: number): TextMaskBox => ({ x1, y1, x2, y2 })
const probability = (...points: Array<[number, number]>) => {
  const out = new Float32Array(W * H)
  for (const [x, y] of points) out[y * W + x] = 1
  return out
}

/** A filled w x h block of probability `p` at (x, y). */
const block = (map: Float32Array, x: number, y: number, w: number, h: number, p: number) => {
  for (let yy = y; yy < y + h; yy++) map.fill(p, yy * W + x, yy * W + x + w)
  return map
}

// Text inside a box castId drew is removed on the box's word, however faint the detector is.
for (const boxes of [
  { bubbles: [box(10, 10, 30, 30)], freeText: [] },
  { bubbles: [], freeText: [box(10, 10, 30, 30)] },
]) {
  const mask = textMask({ probability: block(new Float32Array(W * H), 15, 15, 2, 2, 0.35), width: W, height: H, faces: [], ...boxes })
  assert.equal(at(mask, 15, 15), 1)
}

// Text NO box covers (a sound effect in any script) has to convince on its own: a word that is sure,
// big enough, and near-certain (the rescue rule).
{
  const none = { bubbles: [], freeText: [], faces: [] }
  const sure = textMask({ probability: block(new Float32Array(W * H), 60, 40, 12, 8, 0.9), width: W, height: H, ...none })
  assert.equal(at(sure, 65, 43), 0, 'confident is not enough: line art scores 0.7-0.95 too')
  const bold = textMask({ probability: block(new Float32Array(W * H), 60, 40, 12, 8, 0.97), width: W, height: H, ...none })
  assert.equal(at(bold, 65, 43), 1, 'big and near-certain is removed: the bold SFX')
  const faint = textMask({ probability: block(new Float32Array(W * H), 60, 40, 12, 8, 0.4), width: W, height: H, ...none })
  assert.equal(at(faint, 65, 43), 0, 'hatching the detector half-fires on stays')
  const speck = textMask({ probability: block(new Float32Array(W * H), 60, 40, 1, 1, 0.99), width: W, height: H, ...none })
  assert.equal(at(speck, 60, 40), 0, 'a near-certain speck is not text')
}

// Glyphs of one word are judged together: two nearly touching hits, each too small alone, make one word big enough.
{
  const none = { bubbles: [], freeText: [], faces: [] }
  const pair = block(block(new Float32Array(W * H), 20, 20, 6, 6, 0.97), 28, 20, 6, 6, 0.97)
  assert.equal(at(textMask({ probability: pair, width: W, height: H, ...none }), 22, 22), 1, 'the word is kept')
  const single = block(new Float32Array(W * H), 20, 20, 6, 6, 0.97)
  assert.equal(at(textMask({ probability: single, width: W, height: H, ...none }), 22, 22), 0, 'one glyph alone is too small')
}

// Leftover strokes: a weak piece beside kept text (an SFX's tail or dot) goes with it; the same
// piece alone, or beside text that was rejected, stays.
{
  const none = { bubbles: [], freeText: [], faces: [] }
  const withTail = (p: number) => block(block(new Float32Array(W * H), 30, 30, 12, 8, p), 43, 34, 3, 2, 0.4)
  assert.equal(at(textMask({ probability: withTail(0.97), width: W, height: H, ...none }), 44, 35), 1, 'the tail of kept text joins it')
  assert.equal(at(textMask({ probability: withTail(0.9), width: W, height: H, ...none }), 44, 35), 0, 'the tail of rejected art stays')
  const alone = block(new Float32Array(W * H), 80, 60, 3, 2, 0.4)
  assert.equal(at(textMask({ probability: alone, width: W, height: H, ...none }), 81, 61), 0, 'a lone weak piece stays')
}

// Growth is capped: a big region is grown by growCap of the width, not by growBySize of its side.
{
  const mask = textMask({
    probability: block(new Float32Array(W * H), 20, 20, 40, 40, 0.5),
    width: W,
    height: H,
    bubbles: [box(20, 20, 60, 60)],
    freeText: [],
    faces: [],
  })
  assert.equal(at(mask, 20 - 5, 40), 1, 'grown by 5% of the width')
  assert.equal(at(mask, 20 - 7, 40), 0, 'and no further (0.6 x 40 would have been 24 px)')
}

// A face-like false positive is rejected, while nearby SFX remains. The candidates
// are selected before dilation, so the later expansion cannot poison the SFX.
{
  const mask = textMask({
    probability: probability([15, 45], [53, 35]),
    width: W,
    height: H,
    bubbles: [],
    freeText: [box(10, 40, 22, 52), box(48, 30, 58, 40)],
    faces: [box(45, 25, 65, 45)],
  })
  assert.equal(at(mask, 15, 45), 1, 'nearby SFX survives')
  assert.equal(at(mask, 53, 35), 0, 'face-like component is rejected')
}

console.log('textMask.check: ok')
