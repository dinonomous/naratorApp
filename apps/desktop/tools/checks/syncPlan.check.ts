/**
 * Pins the chapter poller's scheduling math (features/library/syncPlan.ts):
 * fixed interval after success, doubling retry after failures capped at a day,
 * no check for unwatched series, and a stable per-slug jitter that spreads a
 * startup sweep without changing between runs.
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

// Failure backoff uses the same check timestamp: 5 min after a first failure is not yet due, 20 min is.
const failed = (failCount: number) => ({ watched: true, lastCheckedAtMs: NOW - 5 * MIN, failCount })
assert.equal(isDue('one-piece', failed(1), NOW), false)
assert.equal(isDue('one-piece', { watched: true, lastCheckedAtMs: NOW - 20 * MIN, failCount: 1 }, NOW), true)
// The tick interval is short enough to hit every backoff step: never longer than the first retry step.
assert.ok(TICK_INTERVAL_MS <= RETRY_BASE_MS)
assert.ok(TICK_INTERVAL_MS <= CHECK_INTERVAL_MS)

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
