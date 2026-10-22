import assert from 'node:assert/strict'
import { pickFrame } from '../../main/features/chunking/framePick'

const b = (x1: number, y1: number, x2: number, y2: number, conf: number) => ({ x1, y1, x2, y2, conf })

// the most confident box wins, regardless of order
assert.deepEqual(pickFrame([b(0, 0, 50, 50, 0.3), b(10, 20, 300, 400, 0.9), b(5, 5, 60, 60, 0.5)], 400, 600), [10, 20, 300, 400])
// clamped to the crop and rounded
assert.deepEqual(pickFrame([b(-12.4, -3, 420.6, 601.2, 0.8)], 400, 600), [0, 0, 400, 600])
assert.deepEqual(pickFrame([b(10.4, 20.6, 99.5, 199.4, 0.8)], 400, 600), [10, 21, 100, 199])
// nothing found, or a sliver after clamping -> null (castId's rule fills it)
assert.equal(pickFrame([], 400, 600), null)
assert.equal(pickFrame([b(395, 0, 500, 600, 0.9)], 400, 600), null)

console.log('framePick.check: ok')
