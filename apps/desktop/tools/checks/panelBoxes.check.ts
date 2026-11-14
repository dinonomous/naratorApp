/**
 * Self-check for `movePanelBoxes`, the chunk canvas's batch Save, on the real repositories and SQL: a moved box drops
 * what the old pixels described (faces, the auto frame) and moves the hand frame with the crop, an unchanged box is
 * left alone, and one bad panel in the batch rolls the whole batch back.
 */
import assert from 'node:assert/strict'
import { openMemoryDb } from './memoryDb'
import { movePanelBoxes } from '../../main/features/library/panelBoxes'
import * as panelsRepo from '../../main/shared/db/repository/panels'
import * as facesRepo from '../../main/shared/db/repository/panelFaces'

const { sqlite } = openMemoryDb()
sqlite.exec(`
  INSERT INTO series (slug,title) VALUES ('s','S');
  INSERT INTO chapters (id,series_slug,chapter_number) VALUES (1,'s',1),(2,'s',2);
  INSERT INTO scenes (id,chapter_id,scene_index) VALUES (1,1,1),(2,2,1);
  INSERT INTO panels (id,chapter_id,scene_id,panel_index,bbox_x1,bbox_y1,bbox_x2,bbox_y2,trim_bbox,auto_trim_bbox) VALUES
    (10,1,1,1,0,0,800,1000,'[100,100,500,600]','[0,0,800,1000]'),
    (11,1,1,2,0,1000,800,2000,NULL,'[0,0,800,1000]'),
    (20,2,2,1,0,0,800,1000,NULL,NULL);
  INSERT INTO panel_faces (id,panel_id,x1,y1,x2,y2,name) VALUES (1,10,0,0,1,1,'a'),(2,11,0,0,1,1,'b');
`)
const faces = (panelId: number) => facesRepo.listByPanelIds([panelId]).get(panelId)?.length ?? 0

// Panel 10's top edge moves down 50px; panel 11 is sent unchanged.
const moved = movePanelBoxes(1, [
  { panelId: 10, box: { x1: 0, y1: 50, x2: 800, y2: 1000 } },
  { panelId: 11, box: { x1: 0, y1: 1000, x2: 800, y2: 2000 } },
])
assert.deepEqual(moved, [10], 'only a box that changed counts as moved')
const p10 = panelsRepo.getPanel(10)!
assert.deepEqual([p10.bboxX1, p10.bboxY1, p10.bboxX2, p10.bboxY2], [0, 50, 800, 1000])
assert.equal(p10.trimBbox, '[100,50,500,550]', 'the hand frame stays on the same pixels of the new crop')
assert.equal(p10.autoTrimBbox, null, 'the auto frame described the old crop')
assert.equal(faces(10), 0, 'face boxes described the old crop')
const p11 = panelsRepo.getPanel(11)!
assert.equal(p11.autoTrimBbox, '[0,0,800,1000]', 'an unchanged box keeps its auto frame')
assert.equal(faces(11), 1, 'an unchanged box keeps its faces')

// A hand frame the new crop no longer holds is dropped, not squeezed to a sliver.
movePanelBoxes(1, [{ panelId: 10, box: { x1: 0, y1: 590, x2: 800, y2: 1000 } }])
assert.equal(panelsRepo.getPanel(10)!.trimBbox, null)

// A panel from another chapter fails the batch, and the valid edit before it is rolled back with it.
assert.throws(() =>
  movePanelBoxes(1, [
    { panelId: 11, box: { x1: 0, y1: 1100, x2: 800, y2: 2000 } },
    { panelId: 20, box: { x1: 0, y1: 10, x2: 800, y2: 1000 } },
  ]),
)
assert.equal(panelsRepo.getPanel(11)!.bboxY1, 1000, 'nothing in a failed batch is written')
assert.equal(faces(11), 1)

// A hand-drawn panel lands at its reading-order slot and pushes the ones below it down.
const added = panelsRepo.insertPanelInOrder({ chapterId: 1, sceneId: 1, bboxX1: 0, bboxY1: 900, bboxX2: 800, bboxY2: 990 })
assert.equal(added.panelIndex, 2)
assert.equal(panelsRepo.getPanel(11)!.panelIndex, 3)

console.log('panelBoxes.check.ts: all assertions passed')
