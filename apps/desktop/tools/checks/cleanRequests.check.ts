// Pins duplicate cleaning and independent caller cancellation, including requests arriving during cancellation.
import assert from 'node:assert/strict'
import { createCleanRequests } from '../../main/features/cleaning/cleanRequests'
import { CancelledError } from '../../main/shared/cancel'

async function main() {
  const run = createCleanRequests<number>()
  let calls = 0
  let finish!: (value: number) => void
  let shared!: AbortSignal
  const work = (signal: AbortSignal) => {
    calls++
    shared = signal
    return new Promise<number>((resolve) => {
      finish = resolve
    })
  }
  const a = new AbortController()
  const b = new AbortController()
  const first = run('same-frame', work, a.signal)
  const second = run('same-frame', work, b.signal)
  await Promise.resolve()
  a.abort(new CancelledError())
  await assert.rejects(first, /cancelled/)
  assert.equal(shared.aborted, false, 'one caller cannot stop another')
  finish(42)
  assert.equal(await second, 42)
  assert.equal(calls, 1)

  const c = new AbortController()
  const third = run('same-frame', work, c.signal)
  await Promise.resolve()
  c.abort(new CancelledError())
  await assert.rejects(third, /cancelled/)
  assert.equal(shared.aborted, true, 'last caller stops work')
  const oldFinish = finish
  const d = new AbortController()
  const cancelledNew = run('same-frame', work, d.signal)
  d.abort(new CancelledError())
  await assert.rejects(cancelledNew, /cancelled/)
  const replacement = run('same-frame', work)
  assert.equal(calls, 2, 'replacement waits for previous native work')
  oldFinish(0)
  for (let i = 0; i < 8; i++) await Promise.resolve()
  assert.equal(calls, 3)
  finish(7)
  assert.equal(await replacement, 7)
  await assert.rejects(
    run('failed', async () => {
      throw new Error('failed')
    }),
    /failed/,
  )
  assert.equal(await run('failed', async () => 9), 9, 'failed entry is evicted')
  assert.equal(await run('different-frame', async () => 10), 10)
  console.log('cleanRequests.check: ok')
}
void main()
