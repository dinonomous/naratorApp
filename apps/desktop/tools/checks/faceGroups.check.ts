/**
 * Self-check for face grouping. No ONNX, no Electron, no DB.
 *
 * Pins what the greedy clustering this replaces got wrong — order dependence
 * and chaining. Both fail silently: wrong groups still look like groups.
 */
import assert from 'assert'
import { groupFaces } from '../../main/features/cast/faceGroups'

const v = (...xs: number[]) => new Float32Array(xs)
const zeroMean = v(0, 0, 0, 0)

interface Face {
  id: number
  vec: Float32Array | null
}
const face = (id: number, vec: Float32Array | null): Face => ({ id, vec })
const group = (faces: Face[], threshold: number, mean = zeroMean) => groupFaces(faces, (f) => f.vec, mean, threshold)
/** Sorted id partition — the comparable shape of a grouping. */
const partition = (faces: Face[], threshold: number, mean = zeroMean) =>
  group(faces, threshold, mean)
    .map((g) => g.members.map((m) => m.id).sort((a, b) => a - b))
    .sort((a, b) => a[0] - b[0])

// Empty in, empty out.
assert.deepStrictEqual(group([], 0.5), [])

// Identical vectors are one group; orthogonal ones are not.
assert.deepStrictEqual(partition([face(1, v(1, 0, 0, 0)), face(2, v(1, 0, 0, 0))], 0.5), [[1, 2]])
assert.deepStrictEqual(partition([face(1, v(1, 0, 0, 0)), face(2, v(0, 1, 0, 0))], 0.5), [[1], [2]])

// A face with no vector is excluded outright, never grouped: it cannot be judged.
{
  const groups = group([face(1, v(1, 0, 0, 0)), face(2, null)], 0.5)
  assert.deepStrictEqual(
    groups.map((g) => g.members.map((m) => m.id)),
    [[1]],
  )
}

// Singletons survive as size-1 groups — that is the significance signal.
assert.strictEqual(group([face(1, v(1, 0, 0, 0))], 0.5).length, 1)

// Representative is the medoid, not the first face: 2 and 3 sit either side of 1.
{
  const faces = [face(2, v(1, 0.3, 0, 0)), face(1, v(1, 0, 0, 0)), face(3, v(1, -0.3, 0, 0))]
  const groups = group(faces, 0.5)
  assert.strictEqual(groups.length, 1)
  assert.strictEqual(groups[0].representative.id, 1)
}

// Order independence — shuffling the panels must not re-draw the groups.
{
  const faces = [face(1, v(1, 0.1, 0, 0)), face(2, v(1, 0, 0, 0)), face(3, v(0, 1, 0.1, 0)), face(4, v(0, 1, 0, 0)), face(5, v(0, 0, 0, 1))]
  const expected = partition(faces, 0.6)
  assert.deepStrictEqual(expected, [[1, 2], [3, 4], [5]])
  for (const order of [
    [4, 0, 2, 1, 3],
    [2, 3, 4, 1, 0],
    [1, 4, 0, 3, 2],
  ]) {
    assert.deepStrictEqual(
      partition(
        order.map((i) => faces[i]),
        0.6,
      ),
      expected,
    )
  }
}

// No chaining: A~B and B~C with A far from C must not become one group.
{
  const a = face(1, v(1, 0, 0, 0))
  const b = face(2, v(0.75, 0.66, 0, 0))
  const c = face(3, v(0, 1, 0, 0))
  const merged = partition([a, b, c], 0.75)
  assert.ok(!merged.some((g) => g.includes(1) && g.includes(3)), `A and C must not merge: ${JSON.stringify(merged)}`)
}

// Threshold monotonicity: raising it never yields FEWER groups.
{
  const faces = [
    face(1, v(1, 0, 0, 0)),
    face(2, v(0.9, 0.3, 0, 0)),
    face(3, v(0.5, 0.8, 0, 0)),
    face(4, v(0, 1, 0, 0)),
    face(5, v(0, 0.2, 1, 0)),
  ]
  let previous = 0
  for (const threshold of [0.2, 0.4, 0.6, 0.8, 0.95]) {
    const count = group(faces, threshold).length
    assert.ok(count >= previous, `${threshold} gave ${count} groups, below the previous ${previous}`)
    previous = count
  }
}

// Similarity is measured centred — a shared common component must not merge two
// faces that separate once the mean is removed (see meanVector).
{
  const faces = [face(1, v(1, 0.05, 0, 0)), face(2, v(1, -0.05, 0, 0))]
  assert.deepStrictEqual(partition(faces, 0.9), [[1, 2]])
  assert.deepStrictEqual(partition(faces, 0.9, v(1, 0, 0, 0)), [[1], [2]])
}

// Two faces in one panel are two people: identical vectors or not, the same-panel rule keeps them apart.
{
  type P = { id: number; panel: number; vec: Float32Array }
  const ids = (gs: { members: P[] }[]) => gs.map((g) => g.members.map((m) => m.id).sort((a, b) => a - b)).sort((a, b) => a[0] - b[0])
  const same = v(1, 0, 0, 0)
  const twins: P[] = [
    { id: 1, panel: 10, vec: same },
    { id: 2, panel: 10, vec: same },
    { id: 3, panel: 11, vec: same },
  ]
  assert.deepStrictEqual(ids(groupFaces(twins, (f) => f.vec, zeroMean, 0.5)), [[1, 2, 3]], 'without the rule, vectors decide')
  const ruled = ids(groupFaces(twins, (f) => f.vec, zeroMean, 0.5, { panelOf: (f) => f.panel }))
  assert.equal(ruled.length, 2, 'panel 10 holds two people')
  assert.ok(ruled.every((g) => !(g.includes(1) && g.includes(2))))

  // Attach: a singleton joins the nearest multi-face group above the looser bar — but two singletons from one
  // panel never both join the same group.
  const near = v(0.8, 0.6, 0, 0)
  const group2: P[] = [
    { id: 1, panel: 1, vec: same },
    { id: 2, panel: 2, vec: same },
    { id: 3, panel: 3, vec: near },
    { id: 4, panel: 3, vec: near },
    { id: 5, panel: 4, vec: v(0, 0, 1, 0) },
  ]
  const attached = ids(groupFaces(group2, (f) => f.vec, zeroMean, 0.9, { panelOf: (f) => f.panel, attachThreshold: 0.7 }))
  assert.deepStrictEqual(attached, [[1, 2, 3], [4], [5]], 'one of the panel-3 pair joins, the other and the stranger stay out')
}

console.log('faceGroups.check.ts OK')
