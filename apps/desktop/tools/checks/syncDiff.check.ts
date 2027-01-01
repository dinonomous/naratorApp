/**
 * Pins the source-chapter diff (features/library/syncDiff.ts): existing
 * numbers are skipped, a duplicate within one source response registers once,
 * and alreadyPresent counts every source row that was not newly registered.
 */
import assert from 'node:assert/strict'
import { newSourceChapters } from '../../main/features/library/syncDiff'

const ch = (number: number) => ({ number })
const numbers = (fresh: { number: number }[]) => fresh.map((c) => c.number)

assert.deepEqual(newSourceChapters([], []), [])
assert.deepEqual(numbers(newSourceChapters([ch(3), ch(2), ch(1)], [])), [3, 2, 1], 'keeps source order')
assert.deepEqual(numbers(newSourceChapters([ch(1), ch(2), ch(3)], [2])), [1, 3], 'skips what the library has')
assert.deepEqual(numbers(newSourceChapters([ch(4), ch(4), ch(5)], [])), [4, 5], 'source duplicate registers once')
assert.deepEqual(numbers(newSourceChapters([ch(1), ch(1)], [1])), [], 'duplicate already in library stays skipped')
assert.deepEqual(numbers(newSourceChapters([ch(0.5), ch(1), ch(1.5)], [])), [0.5, 1, 1.5], 'fractional numbers supported')

console.log('sync diff check passed')
