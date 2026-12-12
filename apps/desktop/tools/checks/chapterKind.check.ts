// Plan 37 K2: the free rule that decides which chapters a model is asked about. Pure, so it runs here on titles and
// panel counts. The "title card differs from the series' usual one" rule is NOT built: it needs images, so the model
// sees the first panels instead.
import assert from 'node:assert/strict'
import { chapterKindSuspect, medianPanels } from '../../main/features/chapterKind/rule'

const suspect = (title: string | null, panelCount: number, seriesMedianPanels = 60) =>
  chapterKindSuspect({ title, panelCount, seriesMedianPanels })

// title words, any case, as whole words
for (const t of [
  'Side Story: Cooking',
  'SPECIAL EPISODE',
  'Extra 3',
  'Bonus chapter',
  'Notice',
  'Hiatus',
  'Announcement!',
  'Q&A with the author',
  'q & a',
  'Nanny Gaiden - First Masquerade',
  'Spin-off 2',
])
  assert.ok(suspect(t, 60).length > 0, `${t} is a suspect`)
for (const t of ['Chapter 12', 'Extraordinary measures', 'The Specialist', null, ''])
  assert.deepEqual(suspect(t, 60), [], `${String(t)} is not`)

// panel count under half the series median (ch64-73 had 22-38 panels against about 60)
assert.ok(suspect('Ep. 64', 29).length > 0)
assert.deepEqual(suspect('Ep. 64', 30), [], 'exactly half is not under half')
assert.deepEqual(suspect('Ep. 64', 29, 0), [], 'no median (too few chapters) = no panel rule')
assert.deepEqual(suspect('Ep. 64', 0), [], 'an unchunked chapter has no count to judge')
assert.equal(suspect('Side story', 20).length, 2, 'both reasons are listed')

// the median: chapters without panels do not count, and three are needed
assert.equal(medianPanels([60, 62]), 0)
assert.equal(medianPanels([0, 0, 60, 62, 58]), 60)
assert.equal(medianPanels([10, 20, 30, 40]), 25)

console.log('chapterKind.check OK')
