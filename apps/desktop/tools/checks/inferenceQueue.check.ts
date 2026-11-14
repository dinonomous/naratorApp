import assert from 'assert'
import { runSerialized } from '../../main/ml/inferenceQueue'

/** Two devices must never encode at once, and one failed run must not stall the queue. */
async function main() {
  let live = 0
  let maxLive = 0
  const order: string[] = []
  const pool = (name: string, fail = false) => ({
    async run(task: unknown) {
      live++
      maxLive = Math.max(maxLive, live)
      await new Promise((r) => setTimeout(r, 10))
      live--
      order.push(`${name}:${task}`)
      if (fail) throw new Error('boom')
      return task
    },
  })

  const runs = [
    runSerialized(pool('det'), 1, 1),
    runSerialized(pool('clip', true), 2, 1).catch(() => 'failed'),
    runSerialized(pool('det'), 3, 1),
  ]
  const results = await Promise.all(runs)

  assert.strictEqual(maxLive, 1, 'inferences overlapped')
  assert.deepStrictEqual(order, ['det:1', 'clip:2', 'det:3'], 'ran out of order')
  assert.deepStrictEqual(results, [1, 'failed', 3], 'a failed run broke the chain')
  let release!: () => void
  const blocker = runSerialized(
    {
      run: () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    },
    null,
  )
  await new Promise((resolve) => setImmediate(resolve))
  const stopped = new AbortController()
  const cancelled = runSerialized(pool('cancelled'), 4, 0, stopped.signal)
  const reason = new Error('stopped')
  stopped.abort(reason)
  await assert.rejects(cancelled, (err: unknown) => err === reason)
  assert.deepStrictEqual(order, ['det:1', 'clip:2', 'det:3'], 'queued cancellation must settle before the running job finishes')
  release()
  await blocker
  await runSerialized(pool('after-stop'), 5)
  assert.deepStrictEqual(order, ['det:1', 'clip:2', 'det:3', 'after-stop:5'], 'cancelled task ran or broke the queue')

  const alreadyStopped = new AbortController()
  alreadyStopped.abort(reason)
  await assert.rejects(runSerialized(pool('already-stopped'), 6, 0, alreadyStopped.signal), (err: unknown) => err === reason)
  console.log('inferenceQueue.check: ok')
}

main()
