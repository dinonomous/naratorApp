import assert from 'node:assert/strict'
import {
  assertNarrationEditable,
  isNarrationBusy,
  setNarrationEditGate,
  withNarrationEdit,
} from '../../main/features/narration/editing/activity'

async function main() {
  let activePipeline = false
  setNarrationEditGate(() => {
    if (activePipeline) throw new Error('pipeline active')
  })
  activePipeline = true
  await assert.rejects(
    withNarrationEdit('series', async () => {}),
    /pipeline active/,
  )
  assert.equal(isNarrationBusy('series'), false)
  activePipeline = false
  let finish!: () => void
  const hold = new Promise<void>((resolve) => {
    finish = resolve
  })
  const first = withNarrationEdit('series', async () => {
    await hold
  })
  assert.equal(isNarrationBusy('series'), true, 'pipeline startup can see the reservation before the first await')
  await assert.rejects(
    withNarrationEdit('series', async () => {}),
    /already running/,
  )
  assert.throws(() => assertNarrationEditable('series'), /already running/)
  await withNarrationEdit('other', async () => {})
  finish()
  await first
  assert.equal(isNarrationBusy('series'), false)
  await assert.rejects(
    withNarrationEdit('series', async () => {
      throw new Error('failed')
    }),
    /failed/,
  )
  assert.equal(isNarrationBusy('series'), false, 'failed edits release ownership')
  console.log('narrationActivity.check.ts: all assertions passed')
}
void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
