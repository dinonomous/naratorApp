/**
 * beats.ts on a track built to have known answers: a 60 Hz kick every 0.5 s (120 BPM), quiet for the first 10 s and
 * four times louder after (the drop), with a quiet off-beat ripple after each kick that must not count as a beat.
 * The real-track numbers (Montagem Alquimia: 109.1 BPM, drops 26.01 / 60.99 / 100.35 s) were measured once by
 * hand; a check can't ship a copyrighted track.
 */
import assert from 'node:assert/strict'
import { analyzeBeats, storedBeats } from '../../main/features/music/beats'

const RATE = 11025
const SECONDS = 20
const DROP_AT = 10
const PERIOD = 0.5

const samples = new Float32Array(RATE * SECONDS)
const kick = (at: number, amp: number) => {
  const start = Math.round(at * RATE)
  for (let k = 0; k < RATE * 0.2 && start + k < samples.length; k++) {
    const t = k / RATE
    samples[start + k] += amp * Math.exp(-t * 18) * Math.sin(2 * Math.PI * 60 * t)
  }
}
for (let t = 0; t < SECONDS; t += PERIOD) {
  const amp = t < DROP_AT ? 0.15 : 0.6
  kick(t, amp)
  kick(t + 0.12, amp * 0.2) // the ripple
}

const r = analyzeBeats(samples, RATE)

assert.ok(r.bpm !== null && Math.abs(r.bpm - 120) < 2, `120 BPM expected, got ${r.bpm}`)

assert.ok(r.drops.length >= 1, 'the drop is found')
assert.ok(Math.abs(r.drops[0].at - DROP_AT) <= 0.05, `the strongest drop is at ${DROP_AT}s, got ${r.drops[0].at}`)
assert.ok(r.drops[0].riseDb >= 9, `a 4x kick is a big rise, got ${r.drops[0].riseDb} dB`)
assert.ok(
  r.drops.every((d, i) => i === 0 || d.riseDb <= r.drops[i - 1].riseDb),
  'drops come strongest first',
)

// The loud half's beats sit on the 0.5 s grid; the ripple never shows up as its own beat.
const loudBeats = r.beats.filter((t) => t > DROP_AT + 0.5 && t < SECONDS - 0.5)
assert.ok(loudBeats.length >= 15, `about one beat per kick after the drop, got ${loudBeats.length}`)
for (const t of loudBeats) {
  const offGrid = Math.abs(t / PERIOD - Math.round(t / PERIOD)) * PERIOD
  assert.ok(offGrid <= 0.03, `beat at ${t}s is ${offGrid.toFixed(3)}s off the kick grid`)
}

// No pulse at all: no tempo, no beats, no drops, and no throw.
const silent = analyzeBeats(new Float32Array(RATE * 5), RATE)
assert.deepEqual(silent, { bpm: null, beats: [], drops: [] })

// The stored row reads back; an unmeasured or corrupt one is empty, never a throw.
assert.deepEqual(storedBeats({ bpm: r.bpm, beats: JSON.stringify(r.beats), drops: JSON.stringify(r.drops) }), r)
assert.deepEqual(storedBeats({ bpm: null, beats: null, drops: '{oops' }), { bpm: null, beats: [], drops: [] })

console.log(`musicBeats.check: OK (${r.bpm} BPM, drop at ${r.drops[0].at}s +${r.drops[0].riseDb} dB, ${loudBeats.length} beats after it)`)
