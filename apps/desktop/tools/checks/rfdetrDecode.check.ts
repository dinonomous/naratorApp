/**
 * Pins the facebubble head decode (main/ml/rfdetrDecode.ts) against the contract in
 * tools/training/facebubble/src/evaluate.py: sigmoid(logit) >= per-class threshold, cxcywh
 * normalized -> xyxy in the panel's own pixels, the last (background) column ignored, no NMS,
 * no clamp. A typecheck cannot see any of it: a swapped width/height, a `>` for `>=`, or
 * a background logit read as a class would silently mis-box or invent faces.
 */
import assert from 'node:assert/strict'
import { decodeRfDetr } from '../../main/ml/rfdetrDecode'

const T = { face: 0.45, bubble: 0.35, text_free: 0.4 }
const logit = (p: number) => Math.log(p / (1 - p))
const NEG = -20 // sigmoid ~ 2e-9: "not this class"

/** One query per row: [cx,cy,w,h] and logits [face,bubble,text_free,background]. */
function tensors(rows: { box: number[]; logits: number[] }[]) {
  return {
    dets: { data: Float32Array.from(rows.flatMap((r) => r.box)), dims: [1, rows.length, 4] },
    labels: { data: Float32Array.from(rows.flatMap((r) => r.logits)), dims: [1, rows.length, 4] },
  }
}

// cxcywh -> xyxy, scaled by W and H separately (non-square panel).
{
  const out = decodeRfDetr(tensors([{ box: [0.5, 0.25, 0.2, 0.1], logits: [logit(0.9), NEG, NEG, NEG] }]), 800, 2000, T)
  assert.equal(out.face.length, 1)
  const b = out.face[0]
  assert.ok(Math.abs(b.x1 - 320) < 1e-3 && Math.abs(b.x2 - 480) < 1e-3, `x ${b.x1}..${b.x2}`)
  assert.ok(Math.abs(b.y1 - 400) < 1e-3 && Math.abs(b.y2 - 600) < 1e-3, `y ${b.y1}..${b.y2}`)
  assert.ok(Math.abs(b.conf - 0.9) < 1e-6)
  assert.equal(out.bubble.length + out.text_free.length, 0)
}

// Threshold edge: at the threshold keeps (>=), just under drops. Float32 logits, so use a margin.
{
  const out = decodeRfDetr(
    tensors([
      { box: [0.5, 0.5, 0.1, 0.1], logits: [logit(0.4501), NEG, NEG, NEG] },
      { box: [0.5, 0.5, 0.1, 0.1], logits: [logit(0.4499), NEG, NEG, NEG] },
    ]),
    100,
    100,
    T,
  )
  assert.equal(out.face.length, 1, 'only the query above 0.45 survives')
  assert.ok(out.face[0].conf >= 0.45)
  // The comparison itself is >=, not >: threshold 0.5 and a logit of exactly 0 (sigmoid = 0.5).
  const eq = decodeRfDetr(tensors([{ box: [0.5, 0.5, 0.1, 0.1], logits: [0, NEG, NEG, NEG] }]), 100, 100, { ...T, face: 0.5 })
  assert.equal(eq.face.length, 1, 'a score exactly at the threshold is kept')
}

// Background column never yields a detection, however large.
{
  const out = decodeRfDetr(tensors([{ box: [0.5, 0.5, 0.5, 0.5], logits: [NEG, NEG, NEG, 30] }]), 100, 100, T)
  assert.equal(out.face.length + out.bubble.length + out.text_free.length, 0)
}

// Per-class thresholds apply separately: 0.4 passes bubble (0.35) and text_free (0.4) but not face (0.45).
{
  const row = (p: number) => ({ box: [0.5, 0.5, 0.2, 0.2], logits: [logit(p), logit(p), logit(p), NEG] })
  const out = decodeRfDetr(tensors([row(0.4001)]), 100, 100, T)
  assert.deepEqual([out.face.length, out.bubble.length, out.text_free.length], [0, 1, 1])
}

// One query can emit several classes when both pass (matches Python), and Q > 1 keeps every query, no NMS, no clamp.
{
  const out = decodeRfDetr(
    tensors([
      { box: [0.5, 0.5, 0.4, 0.4], logits: [logit(0.8), logit(0.6), NEG, NEG] },
      { box: [0.5, 0.5, 0.4, 0.4], logits: [logit(0.7), NEG, NEG, NEG] }, // identical box: NMS would merge
      { box: [0.0, 0.0, 0.2, 0.2], logits: [NEG, logit(0.9), NEG, NEG] }, // pokes past the origin: no clamp
    ]),
    100,
    100,
    T,
  )
  assert.equal(out.face.length, 2)
  assert.equal(out.bubble.length, 2)
  assert.deepEqual([out.bubble[1].x1, out.bubble[1].y1].map(Math.round), [-10, -10])
}

console.log('rfdetrDecode.check.ts: all assertions passed')
