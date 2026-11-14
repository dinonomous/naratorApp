import assert from 'node:assert/strict'
import { recapKey, recapLengthProblem } from '../../main/features/video/recapPlan'

const a = { chapterNumber: 1, videoAssetId: 'x' }
const b = { chapterNumber: 2, videoAssetId: 'y' }
assert.equal(recapKey([a, b]), recapKey([b, a]), 'order of the input list does not matter, chapter order does')
assert.notEqual(recapKey([a, b]), recapKey([a]), 'a new chapter video changes the key')
assert.notEqual(recapKey([a, b]), recapKey([a, { ...b, videoAssetId: 'z' }]), 'a re-rendered chapter video changes the key')
assert.notEqual(recapKey([a, b]), recapKey([a, { ...b, chapterNumber: 3 }]), 'a renumbered chapter changes the key')
assert.equal(recapKey([]), recapKey([]), 'stable for no chapters')

assert.equal(recapLengthProblem(434.85, [154.17, 133.82, 146.82]), null, 'the measured copy-join drift is fine')
assert.equal(recapLengthProblem(300, [154.17, 133.82, 146.82]), `the joined file is 300.0s but its 3 inputs add up to 434.8s`)
assert.match(recapLengthProblem(null, [1]) ?? '', /no readable length/)
assert.equal(recapLengthProblem(0, []), null, 'nothing joined, nothing expected')
assert.ok(recapLengthProblem(600 + 30, new Array(60).fill(10)), 'a chapter missing from sixty is caught')
console.log('recapPlan.check.ts: all assertions passed')
