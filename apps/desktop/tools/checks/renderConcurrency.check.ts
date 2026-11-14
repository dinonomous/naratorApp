// A failed clip must not delete another active clip's files or start a retry while that clip is still running.
import assert from 'node:assert/strict'
import { runWithConcurrencyLimit } from '../../main/features/video/renderConcurrency'

async function main() {
  let release!: () => void
  const active = new Promise<void>((resolve) => {
    release = resolve
  })
  const failure = new Error('bad clip')
  const started: number[] = []
  let finished = false
  let settled = false
  const result = runWithConcurrencyLimit([0, 1, 2, 3], 2, async (item) => {
    started.push(item)
    if (item === 0) throw failure
    await active
    finished = true
  }).finally(() => {
    settled = true
  })
  const rejected = assert.rejects(result, (e) => e === failure)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(settled, false, 'caller must wait for active clips before cleanup')
  release()
  await rejected
  assert.deepEqual(started, [0, 1], 'no clip admitted after failure')
  assert.equal(finished, true)
  await runWithConcurrencyLimit([], 2, async () => assert.fail('empty list ran'))
  console.log('renderConcurrency.check: ok')
}
void main()
