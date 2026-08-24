/**
 * Self-check for the face-vector math. Runs under plain tsc + node — no ONNX,
 * no Electron, no DB:
 *
 *   npx tsc --outDir /tmp/fvcheck main/features/cast/faceVector.check.ts && node /tmp/fvcheck/...
 *
 * Covers the two things that fail silently rather than loudly: a BLOB round-trip
 * that corrupts a vector, and a centroid that isn't count-neutral.
 */
import assert from 'assert'
import { centroidOf, centreVector, cosineSim, fromBlob, l2Normalize, meanVector, toBlob } from './faceVector'

const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps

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

console.log('faceVector.check.ts OK')
