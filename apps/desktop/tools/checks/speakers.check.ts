import assert from 'assert'
import {
  baselineCorrect,
  checkProposal,
  guess,
  iou,
  nearestFace,
  panelRefs,
  resolveLabels,
  scoreLabel,
  toNorm,
  type StoredLabel,
} from '../../main/features/labelling/speakers'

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

// --- harness proposals: refs, the strict checks, and scoring against a person's labels ------------------
// A 1000x1000 panel so 0-1000 boxes equal pixels. Refs are numbered in reading order whatever the row order.
const refs = panelRefs(1000, 1000, [faces[1], faces[0]], [bubbles[1], bubbles[0]], [{ x1: 600, y1: 600, x2: 700, y2: 650 }])
assert.deepEqual(
  refs.faces.map((r) => [r.ref, r.box.x1]),
  [
    ['F1', 0],
    ['F2', 400],
  ],
)
assert.deepEqual(
  refs.bubbles.map((r) => [r.ref, r.box.y1]),
  [
    ['B1', 0],
    ['B2', 200],
  ],
)
assert.deepEqual(toNorm({ x1: 50, y1: 100, x2: 150, y2: 200 }, 500, 1000), [100, 100, 300, 200])

const ok = checkProposal(
  {
    drawn: [
      { ref: 'NF1', kind: 'face', box: [800, 800, 900, 900] },
      { ref: 'NB1', kind: 'bubble', box: [700, 700, 790, 760] },
    ],
    bubbles: [
      { bubble: 'B1', speaker: 'F1', thought: true },
      { bubble: 'B2', speaker: 'unsure' },
      { bubble: 'NB1', speaker: 'NF1' },
      { bubble: 'T1', speaker: 'narration' },
    ],
  },
  refs,
)
assert.deepEqual(ok.errors, [])
assert.equal(ok.labels.length, 3)
assert.deepEqual([ok.labels[0].speaker, ok.labels[0].thought, ok.labels[0].fx1], ['face', true, 0])
assert.deepEqual([ok.labels[1].fx1, ok.labels[2].speaker], [800, 'narration'], 'a drawn face is a real speaker; T# may be answered')
assert.deepEqual(
  ok.unsure,
  [bubbles[1]].map(({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 })),
)

const bad = checkProposal(
  {
    drawn: [
      { ref: 'NB1', kind: 'bubble', box: [120, 0, 220, 80] }, // B1 again
      { ref: 'X', kind: 'face', box: [0, 0, 50, 50] },
      { ref: 'NF2', kind: 'face', box: [10, 10, 12, 12] },
    ],
    bubbles: [
      { bubble: 'B1', speaker: 'narration', thought: true },
      { bubble: 'B1', speaker: 'F9' },
      { bubble: 'B7', speaker: 'offscreen' },
    ],
  },
  refs,
)
assert.equal(bad.errors.length, 8, bad.errors.join('\n'))
assert.ok(bad.errors.some((e) => e.includes('that is B1')))
assert.ok(bad.errors.some((e) => e.startsWith('not answered: B2')))

// Scoring. The person says B1 = F2's face; a proposal with F1 is wrong, F2 right, unsure is unsure, nothing = missed.
const person = label(bubbles[0], 'face', faces[1])
const said = (f: (typeof faces)[number]) =>
  checkProposal(
    {
      bubbles: [
        { bubble: 'B1', speaker: f === faces[0] ? 'F1' : 'F2' },
        { bubble: 'B2', speaker: 'unsure' },
      ],
    },
    refs,
  )
assert.equal(scoreLabel(person, said(faces[1]).labels, []).outcome, 'correct')
assert.equal(scoreLabel(person, said(faces[0]).labels, []).outcome, 'wrong')
assert.equal(scoreLabel(label(bubbles[1], 'offscreen'), said(faces[0]).labels, said(faces[0]).unsure).outcome, 'unsure')
assert.equal(scoreLabel(person, [], []).outcome, 'missed')
// The nearest-face baseline picks F1 for B1, so it fails this label and passes one that agrees with it.
assert.equal(baselineCorrect(person, faces), false)
assert.equal(baselineCorrect(label(bubbles[0], 'face', faces[0]), faces), true)
assert.equal(baselineCorrect(label(bubbles[0], 'offscreen'), []), true)

console.log('speakers.check.ts: all assertions passed')
