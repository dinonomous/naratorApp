/**
 * Pins cache eviction semantics that types cannot: stale derived files must go
 * first, and a large new file must evict the least-recently-used survivors
 * without touching files that still fit beneath the configured budget.
 */
import assert from 'node:assert/strict'
import { selectCacheEvictions } from '../../main/shared/storage/cachePolicy'

const day = 24 * 60 * 60 * 1000
const now = 100 * day

assert.deepEqual(
  selectCacheEvictions(
    [
      { relPath: 'old.jpg', size: 10, lastAccessedAtMs: now - 31 * day },
      { relPath: 'recent.jpg', size: 10, lastAccessedAtMs: now - day },
    ],
    now,
    100,
    30 * day,
  ),
  ['old.jpg'],
)

assert.deepEqual(
  selectCacheEvictions(
    [
      { relPath: 'oldest.jpg', size: 30, lastAccessedAtMs: 1 },
      { relPath: 'middle.jpg', size: 30, lastAccessedAtMs: 2 },
      { relPath: 'newest.jpg', size: 30, lastAccessedAtMs: 3 },
    ],
    4,
    60,
    1000,
  ),
  ['oldest.jpg'],
)

assert.deepEqual(selectCacheEvictions([{ relPath: 'fits.jpg', size: 60, lastAccessedAtMs: now }], now, 60, 30 * day), [])

console.log('cache policy check passed')
