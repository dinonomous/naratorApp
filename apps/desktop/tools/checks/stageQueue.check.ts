import assert from 'assert'
import { CONTINUITY_STAGES, isQueueBusy, runInOrder } from '../../main/pipeline/stageQueue'
import { STAGE_ORDER } from '../../main/pipeline/types'

/**
 * The narration of chapter 27 must not start while 26's is still writing story
 * memory — and one failed chapter must not wedge every chapter behind it.
 */
async function main() {
  // castResolve is narration's side step (pipeline/run.ts), not a stage: it
  // needs only the narration and feeds only the NEXT chapter's castId. It still
  // needs a per-series turn, or two chapters enrol the same newcomer twice —
  // it gets one by running inside narration's.
  assert.ok(!(STAGE_ORDER as readonly string[]).includes('castResolve'))
  assert.ok(CONTINUITY_STAGES.has('narration'))
  assert.ok(!CONTINUITY_STAGES.has('vision'), 'vision reads only its own chapter, so chapters may run it in parallel')

  const order: string[] = []
  let live = 0
  let maxLive = 0

  const task =
    (name: string, ms: number, fail = false) =>
    async () => {
      live++
      maxLive = Math.max(maxLive, live)
      await new Promise((r) => setTimeout(r, ms))
      live--
      order.push(name)
      if (fail) throw new Error(`${name} failed`)
      return name
    }

  // Same key: strictly one at a time, in the order they were queued — even
  // though the first is the slowest.
  const a = runInOrder('series:narration', task('26', 30))
  const b = runInOrder('series:narration', task('27', 5, true)).catch(() => '27-failed')
  const c = runInOrder('series:narration', task('28', 5))

  assert.equal(isQueueBusy('series:narration'), true, 'a queued key reads as busy')

  // A different key is a different queue: another series, and any stage that
  // isn't continuity-bound, run alongside.
  const other = runInOrder('other:narration', task('other', 5))

  const results = await Promise.all([a, b, c, other])
  assert.deepEqual(results, ['26', '27-failed', '28', 'other'])
  assert.deepEqual(
    order.filter((n) => n !== 'other'),
    ['26', '27', '28'],
    'queued chapters run in the order they were started, never overlapping',
  )
  assert.equal(maxLive, 2, 'only the separate key may overlap — two keys, two runners')

  // A rejection is contained: the chain kept going above, and the key is
  // released once the last task settles, so nothing leaks per series.
  await new Promise((r) => setTimeout(r, 5))
  assert.equal(isQueueBusy('series:narration'), false, 'a drained key is dropped')

  console.log('stageQueue.check.ts: all assertions passed')
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
