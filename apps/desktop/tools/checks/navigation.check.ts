/**
 * Pins main-initiated navigation delivery (main/core/navigation.ts): a path
 * sent while no renderer is listening is kept and handed to the first
 * subscriber exactly once; a path delivered to a live listener is not kept.
 */
import assert from 'node:assert/strict'
import { consumePendingNavigation, navigate, onNavigate } from '../../main/core/navigation'

// No listener: the path is held until the first subscriber consumes it, once.
navigate('/library/series/chapters?slug=one')
assert.equal(consumePendingNavigation(), '/library/series/chapters?slug=one')
assert.equal(consumePendingNavigation(), null, 'consumed once')

// With a listener: delivered live and never replayed later.
const seen: string[] = []
const off = onNavigate((path) => seen.push(path))
navigate('/library/series/chapters?slug=two')
assert.deepEqual(seen, ['/library/series/chapters?slug=two'])
assert.equal(consumePendingNavigation(), null, 'delivered paths are not replayed')
off()
assert.equal(consumePendingNavigation(), null)

// After unsubscribing, paths are held again.
navigate('/library/series/chapters?slug=three')
assert.equal(consumePendingNavigation(), '/library/series/chapters?slug=three')

console.log('navigation check passed')
