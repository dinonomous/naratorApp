// Pins D-1: Stop kills the child (not just between clips), a hang is bounded, quit kills stragglers, and an
// abort is the signal's CancelledError rather than a generic failure. `sleep` stands in for ffmpeg via FFMPEG_PATH.
// Then Settings → Performance: the app-wide slot cap, a Stop while queued for a slot, and each mode's OS priority.
import assert from 'node:assert/strict'
import os from 'node:os'
import { CancelledError, isCancelled } from '../../main/shared/cancel'
import { PERFORMANCE_MODES, performanceProfile, setPerformanceMode } from '../../main/shared/settings/performance'

process.env.FFMPEG_PATH = 'sleep'
import { killAllFfmpeg, runFfmpeg, runFfmpegCapture } from '../../main/shared/media/ffmpeg'

function profiles() {
  for (const cpus of [1, 2, 4, 8, 16, 64]) {
    const [quiet, balanced, fast] = PERFORMANCE_MODES.map((m) => performanceProfile(m, cpus))
    for (const p of [quiet, balanced, fast]) assert.ok(p.ffmpegSlots >= 1, `every mode can render on ${cpus} cpus`)
    assert.ok(
      quiet.ffmpegSlots <= balanced.ffmpegSlots && balanced.ffmpegSlots <= fast.ffmpegSlots,
      `slots rise with the mode (${cpus} cpus)`,
    )
    assert.ok(quiet.ffmpegPriority > balanced.ffmpegPriority && balanced.ffmpegPriority > fast.ffmpegPriority, 'quieter yields more')
    assert.ok(quiet.gpuBreathMs > balanced.gpuBreathMs && fast.gpuBreathMs === 0, 'quieter pauses the GPU longer')
  }
  assert.equal(performanceProfile('fast', 64).ffmpegSlots, 8, 'Fast stops at the measured plateau')
}

async function slots() {
  setPerformanceMode('balanced')
  const { ffmpegSlots } = performanceProfile()
  // One more run than there are slots needs a second round: ~0.8s with the cap, ~0.4s without it.
  const started = Date.now()
  await Promise.all(Array.from({ length: ffmpegSlots + 1 }, () => runFfmpeg(['0.4'])))
  assert.ok(Date.now() - started >= 750, `the ${ffmpegSlots + 1}th run must wait for a slot`)

  // Queued behind full slots, a Stop rejects at once with the CancelledError and never spawns.
  const hogs = Array.from({ length: ffmpegSlots }, () => runFfmpeg(['30']).catch(() => undefined))
  const ac = new AbortController()
  setTimeout(() => ac.abort(new CancelledError()), 50)
  const queuedAt = Date.now()
  await assert.rejects(runFfmpeg(['30'], { signal: ac.signal }), (e) => isCancelled(e))
  assert.ok(Date.now() - queuedAt < 1000, 'a queued Stop does not wait for a slot')
  killAllFfmpeg()
  await Promise.all(hogs)
}

async function priority() {
  if (process.platform === 'win32') return // `nice` is a POSIX reading; Windows maps the same constants to classes
  process.env.FFMPEG_PATH = 'sh'
  for (const mode of PERFORMANCE_MODES) {
    setPerformanceMode(mode)
    // The child reads its own niceness after the parent has had time to set it. Lowering can't go below what
    // this process already runs at, hence the max.
    // `ps` is the POSIX-portable way to read the shell's own niceness (BSD `nice` prints usage with no operand).
    const stderr = await runFfmpegCapture(['-c', 'sleep 0.2; ps -o nice= -p $$ >&2'])
    const want = Math.max(performanceProfile(mode).ffmpegPriority, os.getPriority())
    assert.equal(Number(stderr.trim()), want, `${mode} starts ffmpeg at nice ${want}`)
  }
  process.env.FFMPEG_PATH = 'sleep'
  setPerformanceMode('balanced')
}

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

  profiles()
  await slots()
  await priority()
  console.log('ffmpeg.check.ts: all assertions passed')
}
main()
