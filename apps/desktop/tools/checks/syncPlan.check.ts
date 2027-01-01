/**
 * Pins the chapter poller's scheduling math (features/library/syncPlan.ts):
 * fixed interval after success, doubling retry after failures capped at a day
 * (no jitter on failure retries), no check for unwatched series, and a stable
 * per-slug jitter on success intervals that does not change between runs.
 */
import assert from 'node:assert/strict'
import {
  CHECK_INTERVAL_MS,
  MAX_RETRY_DELAY_MS,
  RETRY_BASE_MS,
  TICK_INTERVAL_MS,
  dueSlugs,
  isDue,
  nextDelayMs,
  slugJitterMs,
  UNCHECKED,
} from '../../main/features/library/syncPlan'

const MIN = 60_000
const NOW = 100 * 24 * 60 * MIN

// Successes wait the base interval; failures retry sooner at first, then back off to the cap.
assert.equal(nextDelayMs(0), CHECK_INTERVAL_MS)
assert.equal(nextDelayMs(1), RETRY_BASE_MS)
assert.equal(nextDelayMs(2), RETRY_BASE_MS * 2)
assert.equal(nextDelayMs(3), RETRY_BASE_MS * 4)
assert.equal(nextDelayMs(99), MAX_RETRY_DELAY_MS)

// Never checked, watched → due immediately; unwatched → never due, even if never checked.
assert.equal(isDue('a', UNCHECKED, NOW), true)
assert.equal(isDue('a', { ...UNCHECKED, watched: false }, NOW), false)

// Checked recently → not due; checked before interval + jitter → due.
const jitter = slugJitterMs('one-piece')
assert.ok(jitter >= 0 && jitter < 10 * MIN, 'jitter stays under ten minutes')
assert.equal(slugJitterMs('one-piece'), jitter, 'jitter is deterministic per slug')
assert.equal(isDue('one-piece', { watched: true, lastCheckedAtMs: NOW - CHECK_INTERVAL_MS, failCount: 0 }, NOW), false)
assert.equal(isDue('one-piece', { watched: true, lastCheckedAtMs: NOW - CHECK_INTERVAL_MS - jitter, failCount: 0 }, NOW), true)

// Failure backoff uses the same check timestamp with no jitter, even for high-jitter slugs:
// a first failure is due at exactly RETRY_BASE_MS, not later.
assert.ok(slugJitterMs('solo-leveling') > 5 * MIN, 'fixture slug has high jitter')
const highJitter = 'solo-leveling'
assert.equal(isDue(highJitter, { watched: true, lastCheckedAtMs: NOW - RETRY_BASE_MS + MIN, failCount: 1 }, NOW), false)
assert.equal(isDue(highJitter, { watched: true, lastCheckedAtMs: NOW - RETRY_BASE_MS, failCount: 1 }, NOW), true)
assert.equal(isDue(highJitter, { watched: true, lastCheckedAtMs: NOW - 5 * MIN, failCount: 2 }, NOW), false)
assert.equal(isDue(highJitter, { watched: true, lastCheckedAtMs: NOW - 2 * RETRY_BASE_MS, failCount: 2 }, NOW), true)

// Success intervals keep the jitter for the same high-jitter slug.
assert.equal(isDue(highJitter, { watched: true, lastCheckedAtMs: NOW - CHECK_INTERVAL_MS, failCount: 0 }, NOW), false)
assert.equal(
  isDue(highJitter, { watched: true, lastCheckedAtMs: NOW - CHECK_INTERVAL_MS - slugJitterMs(highJitter), failCount: 0 }, NOW),
  true,
)
// The tick must be strictly shorter than the first retry step: a failure timestamp is recorded after
// the tick started, so an equal interval would always miss the due time and double the wait.
assert.ok(TICK_INTERVAL_MS < RETRY_BASE_MS)
assert.ok(TICK_INTERVAL_MS < CHECK_INTERVAL_MS)

const rows = new Map([
  ['due', { watched: true, lastCheckedAtMs: null, failCount: 0 }],
  ['fresh', { watched: true, lastCheckedAtMs: NOW, failCount: 0 }],
  ['off', { watched: false, lastCheckedAtMs: null, failCount: 0 }],
])
assert.deepEqual(
  dueSlugs(['due', 'fresh', 'off', 'unseen'], (slug) => rows.get(slug), NOW),
  ['due', 'unseen'],
  'absent row = watched and never checked',
)

console.log('sync plan check passed')
