// Pins what a typecheck cannot: a user Stop must be recognisable as a cancel by TYPE (not message), while a
// plain Error('cancelled') or a timeout's AbortError must not be, or vision/graph.ts would retry after Stop
// or swallow a real failure. Also that a sleep wakes on abort instead of running out its wait.
import assert from 'node:assert/strict'
import { CancelledError, interruptibleSleep, isCancelled } from '../../main/shared/cancel'

const c = new AbortController()
c.abort(new CancelledError())
assert.throws(
  () => c.signal.throwIfAborted(),
  (e) => isCancelled(e),
)

assert.equal(isCancelled(new Error('cancelled')), false)
assert.equal(isCancelled(new DOMException('aborted', 'AbortError')), false)
const t = new AbortController()
t.abort()
assert.throws(
  () => t.signal.throwIfAborted(),
  (e) => !isCancelled(e),
)

async function main() {
  const ac = new AbortController()
  const started = Date.now()
  setTimeout(() => ac.abort(new CancelledError()), 10)
  await assert.rejects(interruptibleSleep(10_000, ac.signal), (e) => isCancelled(e))
  assert.ok(Date.now() - started < 60, 'sleep must reject within 50ms of abort')
  await assert.rejects(interruptibleSleep(10_000, ac.signal), (e) => isCancelled(e))
  console.log('cancel.check.ts: all assertions passed')
}
main()
