// Plan 37 C3/C4 pure parts: vision's disputed tags -> the faces to re-check -> the batches to ask again, and the
// report's face flags. Vision's word alone changes nothing: only a face castId named as drawn is ever re-checked.
import assert from 'node:assert/strict'
import { disputedFaces, type CheckableFace } from '../../main/features/cast/faceCheckPlan'
import { batchesToRedo } from '../../main/features/vision/disputes'
import { faceFlags } from '../../main/pipeline/jobReport'

const face = (id: number, panelId: number, name: string | null, over: Partial<CheckableFace> = {}): CheckableFace => ({
  id,
  panelId,
  name,
  autoName: name,
  gap: 0.5,
  checkVerdict: null,
  ...over,
})
const panels = [
  { id: 10, panelIndex: 1 },
  { id: 11, panelIndex: 2 },
  { id: 12, panelIndex: 3 },
]
const faces = [
  face(1, 10, 'Alan'),
  face(2, 10, 'Evan'),
  face(3, 11, 'Alan'),
  face(4, 12, 'Alan', { name: 'Evan' }), // a person (or the check) retagged it: not castId's name any more
  face(5, 12, null), // unnamed (#N)
  face(6, 12, 'Bea', { checkVerdict: 'right' }), // already checked: a dispute still re-asks it, once
]
assert.deepEqual(disputedFaces([{ panel: 1, tag: 'alan' }], panels, faces), [1], 'by panel and tag, case-insensitively')
assert.deepEqual(
  disputedFaces(
    [
      { panel: 1, tag: 'Alan' },
      { panel: 2, tag: 'Alan' },
      { panel: 1, tag: 'Alan' },
    ],
    panels,
    faces,
  ),
  [1, 3],
)
assert.deepEqual(disputedFaces([{ panel: 3, tag: 'Evan' }], panels, faces), [], 'a retagged face is never re-opened by vision')
assert.deepEqual(disputedFaces([{ panel: 3, tag: '#2' }], panels, faces), [], 'an unnamed #N tag has nothing to check')
assert.deepEqual(disputedFaces([{ panel: 3, tag: 'Bea' }], panels, faces), [6])
assert.deepEqual(disputedFaces([{ panel: 9, tag: 'Alan' }], panels, faces), [], 'a panel vision invented')
assert.deepEqual(disputedFaces([{ panel: 1, tag: 'Bea' }], panels, faces), [], 'a tag that is not on that panel')

// batches: only those carrying a retagged panel; a CONTEXT panel does not count
const batches = [
  { batchNo: 1, panels: [{ id: 10 }, { id: 11 }], context: null },
  { batchNo: 2, panels: [{ id: 12 }, { id: 13 }], context: { id: 11 } },
  { batchNo: 3, panels: [{ id: 14 }], context: { id: 13 } },
]
assert.deepEqual(
  batchesToRedo(batches, new Set([11])).map((b) => b.batchNo),
  [1],
  'panel 11 is batch 2 context only',
)
assert.deepEqual(
  batchesToRedo(batches, new Set([10, 14])).map((b) => b.batchNo),
  [1, 3],
)
assert.deepEqual(batchesToRedo(batches, new Set()), [])

// J5: unsure faces count under a gate only (a stop job counts the review itself); changed faces always
assert.deepEqual(faceFlags({ unsure: 0, changed: 0 }, true), [])
assert.equal(faceFlags({ unsure: 2, changed: 1 }, true).length, 2)
assert.deepEqual(faceFlags({ unsure: 2, changed: 0 }, false), [])
assert.equal(faceFlags({ unsure: 2, changed: 3 }, false).length, 1)

console.log('faceDisputes.check: ok')
