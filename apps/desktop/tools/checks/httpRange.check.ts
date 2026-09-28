import assert from 'assert'
import { parseRange } from '../../main/shared/storage/httpRange'

// The media server's Range parsing: what <audio>/<video> seeking depends on.
const size = 1000

assert.deepEqual(parseRange('bytes=0-', size), { start: 0, end: 999 })
assert.deepEqual(parseRange('bytes=100-199', size), { start: 100, end: 199 })
assert.deepEqual(parseRange('bytes=900-5000', size), { start: 900, end: 999 }, 'end clamps to the file')
assert.deepEqual(parseRange('bytes=-100', size), { start: 900, end: 999 }, 'suffix = LAST n bytes')
assert.deepEqual(parseRange('bytes=-5000', size), { start: 0, end: 999 }, 'oversized suffix = whole file')

assert.equal(parseRange('bytes=1000-', size), null, 'start past EOF is 416')
assert.equal(parseRange('bytes=200-100', size), null, 'reversed range is 416')
assert.equal(parseRange('bytes=-0', size), null, 'empty suffix is 416')

assert.equal(parseRange('bytes=0-1,5-9', size), undefined, 'multi-range falls back to a full 200')
assert.equal(parseRange('items=0-1', size), undefined)
assert.equal(parseRange('bytes=-', size), undefined)

console.log('httpRange.check.ts: all assertions passed')
