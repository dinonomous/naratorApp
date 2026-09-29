/**
 * The shared 429 window every concurrent call on one LLMService waits out.
 * A later, shorter retry hint must never cut short a window already running,
 * or the callers still waiting on the longer one wake early and hit the limit.
 */
import assert from 'node:assert/strict'
import { Cooldown } from '../../main/shared/llm/cooldown'

const c = new Cooldown()
assert.equal(c.waitMs(1000), 0, 'untripped: no wait')

c.trip(1000, 15_000)
assert.equal(c.waitMs(1000), 15_000)
assert.equal(c.waitMs(10_000), 6_000, 'counts down')

c.trip(2000, 1000) // shorter hint from a second 429
assert.equal(c.waitMs(10_000), 6_000, 'a shorter trip never shortens the window')

c.trip(10_000, 20_000)
assert.equal(c.waitMs(10_000), 20_000, 'a longer trip extends it')

assert.equal(c.waitMs(40_000), 0, 'expired: no wait, never negative')

console.log('cooldown.check.ts: all assertions passed')
