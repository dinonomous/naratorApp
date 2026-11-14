// Pins app-wide admission, queued Stop, failure release, and reducing the limit during active work.
import assert from 'node:assert/strict'
import { createWorkLimiter } from '../../main/shared/workLimiter'
import { CancelledError } from '../../main/shared/cancel'

async function main() {
  let limit = 2
  const run = createWorkLimiter(() => limit)
  const releases: Array<() => void> = []
  let started = 0
  const work = () =>
    run(
      () =>
        new Promise<void>((resolve) => {
          started++
          releases.push(resolve)
        }),
    )
  const first = work()
  const second = work()
  const third = work()
  assert.equal(started, 2)
  const stopped = new AbortController()
  const reason = new CancelledError()
  const cancelled = run(async () => assert.fail('cancelled work ran'), stopped.signal)
  stopped.abort(reason)
  await assert.rejects(cancelled, (e) => e === reason)
  limit = 1
  releases.shift()!()
  await first
  assert.equal(started, 2, 'lower limit admits nothing until existing work drains')
  releases.shift()!()
  await second
  await Promise.resolve()
  assert.equal(started, 3)
  releases.shift()!()
  await third
  await assert.rejects(
    run(async () => {
      throw new Error('failed')
    }),
    /failed/,
  )
  assert.equal(await run(async () => 42), 42, 'failure releases capacity')
  await assert.rejects(
    run(async () => assert.fail('already aborted work ran'), stopped.signal),
    (e) => e === reason,
  )
  console.log('workLimiter.check: ok')
}
void main()
