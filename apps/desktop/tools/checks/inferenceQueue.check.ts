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
  console.log('inferenceQueue.check: ok')
}

main()
