import assert from 'assert'
import { guess, iou, nearestFace, resolveLabels, type StoredLabel } from '../../main/features/cast/speakers'

// The speaker label editor's geometry: the first guess, and stored labels finding their boxes again after a re-detection.
const faces = [
  { id: 1, x1: 0, y1: 0, x2: 100, y2: 100 },
  { id: 2, x1: 400, y1: 0, x2: 500, y2: 100 },
]
const bubbles = [
  { id: 10, x1: 120, y1: 0, x2: 220, y2: 80 }, // beside face 1
  { id: 11, x1: 300, y1: 200, x2: 380, y2: 260 }, // nearer face 2
]

assert.equal(iou(faces[0], faces[0]), 1)
assert.equal(iou(faces[0], faces[1]), 0)
assert.equal(nearestFace(bubbles[0], faces), 1)
assert.equal(nearestFace(bubbles[1], faces), 2)
assert.equal(nearestFace(bubbles[0], []), null)
assert.deepEqual(guess(bubbles[0], faces), { kind: 'face', faceId: 1, thought: false })
assert.deepEqual(guess(bubbles[0], []), { kind: 'offscreen', faceId: null, thought: false }, 'no face detected = nobody visible')

const label = (
  b: { x1: number; y1: number; x2: number; y2: number },
  speaker: StoredLabel['speaker'],
  f?: { x1: number; y1: number; x2: number; y2: number },
  thought = false,
): StoredLabel => ({
  bx1: b.x1,
  by1: b.y1,
  bx2: b.x2,
  by2: b.y2,
  speaker,
  thought,
  fx1: f?.x1 ?? null,
  fy1: f?.y1 ?? null,
  fx2: f?.x2 ?? null,
  fy2: f?.y2 ?? null,
})

// A person said bubble 10 belongs to face 2 (NOT the nearest) as a thought, and bubble 11 is narration.
const stored = [label(bubbles[0], 'face', faces[1], true), label(bubbles[1], 'narration', undefined, true)]
const first = resolveLabels(stored, bubbles, faces)
assert.deepEqual(
  [...first.saved],
  [
    [10, { kind: 'face', faceId: 2, thought: true }],
    [11, { kind: 'narration', faceId: null, thought: false }], // narration is never a thought
  ],
)
assert.deepEqual([first.drawnBubbles, first.drawnFaces], [[], []], 'every box had a detection')

// The detector was re-run: new ids, boxes moved by a few pixels. The labels still land on the same objects.
const redetectedFaces = [
  { id: 71, x1: 3, y1: 2, x2: 104, y2: 98 },
  { id: 72, x1: 396, y1: 4, x2: 503, y2: 102 },
]
const redetectedBubbles = [
  { id: 90, x1: 118, y1: 3, x2: 224, y2: 82 },
  { id: 91, x1: 298, y1: 197, x2: 377, y2: 262 },
]
assert.deepEqual([...resolveLabels(stored, redetectedBubbles, redetectedFaces).saved.keys()], [90, 91])
assert.equal(resolveLabels(stored, redetectedBubbles, redetectedFaces).saved.get(90)?.faceId, 72)

// Boxes a person DREW: a head turned away (never detected as a face) that two bubbles belong to, and a missed bubble.
const head = { x1: 600, y1: 300, x2: 700, y2: 400 }
const missed = { x1: 600, y1: 450, x2: 760, y2: 520 }
const handDrawn = resolveLabels(
  [label(bubbles[0], 'face', head), label(missed, 'face', head), label(bubbles[1], 'offscreen')],
  bubbles,
  faces,
)
assert.deepEqual(handDrawn.drawnFaces, [{ id: -1, ...head }], 'one drawn face, shared by both bubbles, with a negative id')
assert.deepEqual(handDrawn.drawnBubbles, [{ id: -2, ...missed }])
assert.deepEqual(
  [...handDrawn.saved],
  [
    [10, { kind: 'face', faceId: -1, thought: false }],
    [-2, { kind: 'face', faceId: -1, thought: false }],
    [11, { kind: 'offscreen', faceId: null, thought: false }],
  ],
)
// The same labels after the detector learned to find that head: the drawn box gives way to the detection.
const learned = resolveLabels([label(bubbles[0], 'face', head)], bubbles, [...faces, { id: 3, x1: 598, y1: 303, x2: 702, y2: 398 }])
assert.deepEqual([learned.saved.get(10)?.faceId, learned.drawnFaces.length], [3, 0])

console.log('speakers.check.ts: all assertions passed')
