/**
 * Self-check for the face-vector math. No ONNX, no Electron, no DB.
 *
 * Covers the two things that fail silently rather than loudly: a BLOB round-trip
 * that corrupts a vector, and a centroid that isn't count-neutral.
 */
import assert from 'assert'
import { expandBox } from '../../main/shared/media/panelGeometry'
import {
  centroidOf,
  centreVector,
  cosineSim,
  fromBlob,
  l2Normalize,
  matchAgainstGallery,
  meanVector,
  toBlob,
} from '../../main/features/cast/faceVector'

const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps
const v = (...xs: number[]) => new Float32Array(xs)

// BLOB round-trip preserves values and length.
{
  const v = new Float32Array([0.5, -0.25, 1, 0])
  const back = fromBlob(toBlob(v))
  assert.strictEqual(back.length, v.length)
  for (let i = 0; i < v.length; i++) assert.strictEqual(back[i], v[i])
}

// fromBlob must copy, not view: a Buffer sliced at a non-4-aligned offset would
// throw or misread if we built a Float32Array straight over it.
{
  const v = new Float32Array([1, 2, 3, 4])
  const padded = Buffer.concat([Buffer.alloc(1), toBlob(v)])
  const back = fromBlob(padded.subarray(1))
  for (let i = 0; i < v.length; i++) assert.strictEqual(back[i], v[i])
}

// l2Normalize: unit length, and a zero vector doesn't divide by zero.
{
  assert.ok(approx(Math.hypot(...l2Normalize(new Float32Array([3, 4]))), 1))
  assert.ok(l2Normalize(new Float32Array([0, 0])).every((x) => x === 0))
}

// Centring exposes a difference that raw cosine hides — the whole reason it exists.
{
  const a = new Float32Array([1, 0.02])
  const b = new Float32Array([1, -0.02])
  assert.ok(cosineSim(a, b) > 0.999, 'raw cosine should find these near-identical')
  const mean = meanVector([a, b])
  assert.ok(cosineSim(centreVector(a, mean), centreVector(b, mean)) < -0.999, 'centred should oppose them')
}

// Centroid is count-neutral: duplicating a reference must not change it. This is
// the property `max` over references lacks, which is why max lost.
{
  const mean = new Float32Array([0, 0, 0])
  const x = new Float32Array([1, 0, 0])
  const y = new Float32Array([0, 1, 0])
  const two = centroidOf([x, y], mean)
  const lopsided = centroidOf([x, x, x, y], mean)
  assert.ok(cosineSim(two, lopsided) < 0.999, 'sanity: differing ref sets give differing centroids')
  const dup = centroidOf([x, y, x, y], mean)
  assert.ok(cosineSim(two, dup) > 0.9999, 'duplicating every ref must leave the centroid unchanged')
}

// Centroid of a single reference is just that reference, centred.
{
  const mean = new Float32Array([0.1, 0.1])
  const r = new Float32Array([1, 0])
  assert.ok(cosineSim(centroidOf([r], mean), centreVector(r, mean)) > 0.9999)
}

// --- the gap rule ------------------------------------------------------------
// The property that matters: the matcher abstains on a close call. Both failure
// directions cost, but a confidently wrong name is the one that propagates.

const zeroMean = v(0, 0, 0)

// A clear winner gets named.
{
  const m = matchAgainstGallery(
    v(1, 0, 0),
    [
      { name: 'a', centroid: v(1, 0, 0) },
      { name: 'b', centroid: v(0, 1, 0) },
    ],
    zeroMean,
    0.15,
  )
  assert.strictEqual(m.name, 'a')
  assert.strictEqual(m.runnerUp, 'b')
  assert.ok(m.gap > 0.15)
}

// A near-tie abstains — but still reports what it would have guessed, so a
// caller can tell "too close to call" from "nothing resembled this at all".
{
  const m = matchAgainstGallery(
    v(1, 0, 0),
    [
      { name: 'a', centroid: v(1, 0, 0) },
      { name: 'b', centroid: l2Normalize(v(0.999, 0.045, 0)) },
    ],
    zeroMean,
    0.15,
  )
  assert.strictEqual(m.name, null, 'near-tie must abstain')
  assert.strictEqual(m.best, 'a')
  assert.ok(m.gap < 0.15)
}

// The query is centred before comparison: with a mean that absorbs the shared
// component, ranking must follow the centred geometry, not the raw vectors.
{
  const m = matchAgainstGallery(
    v(1, 0.5, 0),
    [
      { name: 'a', centroid: v(0, 1, 0) },
      { name: 'b', centroid: v(0, -1, 0) },
    ],
    v(1, 0, 0),
    0.15,
  )
  assert.strictEqual(m.best, 'a')
}

// Ranking is by score, not gallery order.
{
  const m = matchAgainstGallery(
    v(1, 0, 0),
    [
      { name: 'first', centroid: v(0, 1, 0) },
      { name: 'second', centroid: v(1, 0, 0) },
    ],
    zeroMean,
    0.15,
  )
  assert.strictEqual(m.best, 'second')
}

// A one-entry gallery has no runner-up, so no gap exists to judge by. Throwing
// beats returning "closest of one", which reads as a confident match.
assert.throws(() => matchAgainstGallery(v(1, 0, 0), [{ name: 'only', centroid: v(1, 0, 0) }], zeroMean, 0.15))

// expandBox grows symmetrically and clamps to the image.
{
  assert.deepStrictEqual(expandBox({ x1: 10, y1: 10, x2: 20, y2: 20 }, 0.5, 100, 100), { x1: 5, y1: 5, x2: 25, y2: 25 })
  assert.deepStrictEqual(expandBox({ x1: 0, y1: 0, x2: 10, y2: 10 }, 1, 100, 100), { x1: 0, y1: 0, x2: 20, y2: 20 })
  assert.deepStrictEqual(expandBox({ x1: 90, y1: 90, x2: 100, y2: 100 }, 1, 100, 100), { x1: 80, y1: 80, x2: 100, y2: 100 })
}

console.log('faceVector.check.ts OK')
