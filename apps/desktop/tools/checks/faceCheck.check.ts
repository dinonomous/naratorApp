import assert from 'node:assert/strict'
import { actionsFrom, batchFaces, candidatesFor, uncertainFaces, type CheckableFace } from '../../main/features/cast/faceCheckPlan'
import * as facesRepo from '../../main/shared/db/repository/panelFaces'
import { openMemoryDb } from './memoryDb'

// Plan 37 C1/C2, the pure parts: which names are uncertain, how a request is cut, what an answer does.
const face = (id: number, panelId: number, name: string | null, gap: number, over: Partial<CheckableFace> = {}): CheckableFace => ({
  id,
  panelId,
  name,
  autoName: name,
  gap,
  checkVerdict: null,
  ...over,
})
const known = new Set(['alan', 'evan', 'bea'])
const ids = (r: { id: number }[]) => r.map((x) => x.id)

{
  const faces = [
    face(1, 1, 'Alan', 0.5), // sure
    face(2, 1, 'Evan', 0.05), // low gap
    face(3, 2, 'Bea', 0.6), // twice in one panel...
    face(4, 2, 'bea', 0.7), // ...case-insensitively
    face(5, 3, 'Newbie', 0.9), // first appearance
    face(6, 3, 'Evan', 0.01, { name: 'Alan' }), // a person retagged it: never asked
    face(7, 4, 'Evan', 0.01, { checkVerdict: 'right' }), // already asked
    face(8, 4, null, 0), // unnamed
    face(9, 5, 'Evan', 0.01, { autoName: null }), // a person named it
    face(10, 6, 'Newbie', 0.01), // low gap AND first: two reasons, so first in line
  ]
  const out = uncertainFaces(faces, { gapBelow: 0.2, knownBefore: known })
  assert.deepEqual(ids(out), [10, 2, 3, 4, 5], 'most reasons first, then lowest gap')
  assert.deepEqual(out[0].why, ['lowGap', 'first'])
  assert.deepEqual(out.find((o) => o.id === 3)!.why, ['twice'])
  assert.deepEqual(ids(uncertainFaces(faces, { gapBelow: 0.2, knownBefore: known, limit: 2 })), [10, 2], 'the chapter cap keeps the worst')
  assert.deepEqual(uncertainFaces([face(1, 1, 'Alan', 0.5)], { gapBelow: 0.2, knownBefore: known }), [], 'a sure name is never asked')
}

{
  const faces = Array.from({ length: 19 }, (_, i) => ({ id: i, panelId: 19 - i }))
  const batches = batchFaces(faces, 8)
  assert.deepEqual(
    batches.map((b) => b.length),
    [8, 8, 3],
    'at most 8 faces a request',
  )
  assert.deepEqual(
    batches.flat().map((f) => f.panelId),
    [...Array(19)].map((_, i) => i + 1),
    'panels in reading order',
  )
  const shared = batchFaces([{ panelId: 2 }, { panelId: 1 }, { panelId: 2 }], 8)
  assert.equal(shared.length, 1)
}

assert.deepEqual(candidatesFor(['A', 'B', 'C', 'D'], 'B', 3), ['A', 'B', 'C'])
assert.deepEqual(candidatesFor(['A', 'B', 'C', 'D'], 'D', 3), ['A', 'B', 'D'], 'the current name always makes the sheet')
assert.deepEqual(candidatesFor(['A'], 'Z', 3), ['A', 'Z'])
assert.deepEqual(candidatesFor(['A', 'B'], null, 3), ['A', 'B'])

{
  const asked = [
    { id: 1, current: 'Alan', candidates: ['Alan', 'Evan', 'Bea'] },
    { id: 2, current: 'Alan', candidates: ['Alan', 'Evan', 'Bea'] },
    { id: 3, current: 'Alan', candidates: ['Alan', 'Evan'] },
    { id: 4, current: 'Alan', candidates: ['Alan', 'Evan', 'Bea'] },
    { id: 5, current: 'Alan', candidates: ['Alan', 'Evan', 'Bea'] },
    { id: 6, current: 'Alan', candidates: ['Alan', 'Evan', 'Bea'] },
  ]
  const actions = actionsFrom(asked, [
    { face: 1, choice: 'A', reason: 'same scar' },
    { face: 2, choice: 'C', reason: 'ponytail' },
    { face: 3, choice: 'C', reason: 'only two were offered' },
    { face: 4, choice: 'new', reason: 'nobody here' },
    { face: 5, choice: 'unsure', reason: 'blurred' },
    { face: 1, choice: 'B', reason: 'a second answer for 1 is ignored' },
    { face: 99, choice: 'A', reason: 'a face that was not asked' },
  ])
  assert.deepEqual(
    actions.map((a) => a.kind + (a.kind === 'retag' ? `:${a.name}` : '')),
    ['right', 'retag:Bea', 'unsure', 'new', 'unsure', 'unsure'],
    'confirming the current name is a no-op; a missing answer or a letter never offered changes nothing',
  )
  assert.equal(actions[5].kind === 'unsure' && actions[5].reason, 'no answer')
}

// The columns: castId's name survives a person and a faceCheck; a re-identify verdict writes it again; a check never touches it.
{
  const { sqlite } = openMemoryDb()
  sqlite.exec(`
    INSERT INTO series (slug,title) VALUES ('s','S');
    INSERT INTO chapters (id,series_slug,chapter_number) VALUES (1,'s',1);
    INSERT INTO scenes (id,chapter_id,scene_index) VALUES (1,1,1);
    INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (1,1,1,1);
    INSERT INTO panel_faces (id,panel_id,x1,y1,x2,y2) VALUES (1,1,0,0,5,5),(2,1,6,0,9,5);`)
  const row = (id: number) => facesRepo.getById(id)!
  facesRepo.updateVerdicts([
    { id: 1, name: 'Alan', best: 'Alan', gap: 0.1 },
    { id: 2, name: null, best: 'Evan', gap: 0.0 },
  ])
  assert.equal(row(1).autoName, 'Alan')
  assert.equal(row(2).autoName, null, 'no name, no record')
  facesRepo.setName(1, 'Evan') // a person retags
  assert.deepEqual([row(1).name, row(1).autoName], ['Evan', 'Alan'], "a hand retag leaves castId's name")
  facesRepo.rejectName(1, 'Evan')
  assert.equal(row(1).autoName, 'Alan')
  facesRepo.setName(2, 'Bea')
  facesRepo.setCheck(2, { verdict: 'new', reason: 'nobody', name: null })
  assert.deepEqual(
    [row(2).name, row(2).checkVerdict, row(2).autoName, row(2).rejectedName],
    [null, 'new', null, null],
    "a check never writes castId's record or a person's rejection",
  )
  facesRepo.setCheck(2, { verdict: 'unsure', reason: 'blurred' })
  assert.equal(row(2).checkVerdict, 'unsure')
  facesRepo.setCheck(1, { verdict: 'right', reason: 'ok', name: 'Alan' })
  assert.equal(row(1).name, 'Alan', 'a verdict with a name writes it')
  facesRepo.setAutoName(1, null)
  assert.equal(row(1).autoName, null)
}

console.log('faceCheck.check: ok')
