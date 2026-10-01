// Pins D-1: Stop kills the child (not just between clips), a hang is bounded, quit kills stragglers, and an
// abort is the signal's CancelledError rather than a generic failure. `sleep` stands in for ffmpeg via FFMPEG_PATH.
import assert from 'node:assert/strict'
import { CancelledError, isCancelled } from '../../main/shared/cancel'

process.env.FFMPEG_PATH = 'sleep'
import { killAllFfmpeg, runFfmpeg } from '../../main/shared/media/ffmpeg'

async function main() {
  const ac = new AbortController()
  const started = Date.now()
  setTimeout(() => ac.abort(new CancelledError()), 50)
  await assert.rejects(runFfmpeg(['30'], { signal: ac.signal }), (e) => isCancelled(e))
  assert.ok(Date.now() - started < 2000, 'abort must kill the child, not wait for it')

  await assert.rejects(runFfmpeg(['30'], { signal: ac.signal }), (e) => isCancelled(e)) // already aborted: never spawns

  await assert.rejects(runFfmpeg(['30'], { timeoutMs: 100 }), (e) => !isCancelled(e) && /timed out/.test((e as Error).message))

  const pending = runFfmpeg(['30'])
  setTimeout(killAllFfmpeg, 50)
  await assert.rejects(pending, /exited with code/) // killed by quit: surfaces as a failure, process is gone

  await runFfmpeg(['0']) // a normal exit still resolves
  console.log('ffmpeg.check.ts: all assertions passed')
}
main()
