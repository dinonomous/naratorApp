/**
 * The scorer decides what a viewer hears under a whole chapter, and it decides
 * it from tags a language model wrote and numbers ffmpeg measured — so the
 * failure modes are musical, not type-level: a bed restarting every eight
 * seconds, two beds overlapping, a three-minute track running past its cue, a
 * loud master pinning the narration.
 *
 * Pinned here because none of that shows up in a typecheck and all of it is
 * obvious in an export.
 */
import assert from 'node:assert/strict'
import {
  chooseByRules,
  planMusic,
  playableSeconds,
  type MusicClip,
  type MusicCue,
  type MusicTrackChoice,
} from '../../main/features/music/musicPlan'
import { MUSIC } from '../../main/features/music/music.config'
import { bedGain } from '../../main/features/music/measure'

// Sequential clips from [emotion, duration] or [emotion, duration, intensity].
function clips(rows: Array<[string, number] | [string, number, number]>): MusicClip[] {
  let start = 0
  return rows.map(([emotion, duration, intensity]) => {
    const clip = { start, duration, emotion, intensity: intensity ?? 0.5 }
    start += duration
    return clip
  })
}

function track(over: Partial<MusicTrackChoice> & { assetId: string }): MusicTrackChoice {
  return {
    emotion: 'neutral',
    loudnessLufs: -30, // exactly bed level, so gain is 1 and stays out of the way
    energy: null,
    duration: 600,
    leadInSeconds: 0,
    tailSeconds: 0,
    ...over,
  }
}

// Cues must never overlap: two beds playing at once is the one result that is
// unmistakably broken rather than merely unmusical.
function assertNoOverlap(cues: MusicCue[], label: string): void {
  for (let i = 1; i < cues.length; i++) {
    assert.ok(cues[i].start >= cues[i - 1].start + cues[i - 1].length - 1e-6, `${label}: cue ${i} starts before cue ${i - 1} ends`)
  }
}

// ── Nothing to score ───────────────────────────────────────────────────────
assert.deepEqual(planMusic([], [track({ assetId: 'a' })]), [], 'no clips, no music')
assert.deepEqual(planMusic(clips([['tension', 60]]), []), [], 'an empty library scores nothing')

// ── One emotion, one cue ───────────────────────────────────────────────────
const steady = planMusic(
  clips([
    ['tension', 30],
    ['tension', 30],
    ['tension', 30],
  ]),
  [track({ assetId: 'dark', emotion: 'tension' })],
)
assert.equal(steady.length, 1, 'three tense panels are one cue, not three')
assert.equal(steady[0].assetId, 'dark')
assert.equal(steady[0].start, 0)
assert.equal(steady[0].length, 90)
assert.equal(steady[0].loopSeconds, null, 'a file that covers the run does not loop')

// ── A short flash of another mood does not restart the score ───────────────
const flash = planMusic(
  clips([
    ['tension', 60],
    ['humor', 6],
    ['tension', 60],
  ]),
  [track({ assetId: 'dark', emotion: 'tension' }), track({ assetId: 'light', emotion: 'humor' })],
)
assert.equal(flash.length, 1, 'a 6s beat is absorbed, not scored')
assert.equal(flash[0].emotion, 'tension')
assert.equal(flash[0].length, 126, 'the absorbed beat still gets music — the tense bed keeps playing')

// A real change of mood, both sides long enough, IS two cues that touch.
const shift = planMusic(
  clips([
    ['tension', 60],
    ['sadness', 60],
  ]),
  [track({ assetId: 'dark', emotion: 'tension' }), track({ assetId: 'slow', emotion: 'sadness' })],
)
assert.deepEqual(
  shift.map((c) => c.assetId),
  ['dark', 'slow'],
)
assert.deepEqual(
  shift.map((c) => c.start),
  [0, 60],
)
assert.equal(shift[0].length + shift[1].length, 120, 'the score covers the chapter with no gap')
assertNoOverlap(shift, 'shift')

// The absorbing run is the LONGER neighbour, not simply the previous one.
const absorbed = planMusic(
  clips([
    ['warmth', 30],
    ['hype', 5],
    ['tension', 90],
  ]),
  [
    track({ assetId: 'warm', emotion: 'warmth' }),
    track({ assetId: 'fast', emotion: 'hype' }),
    track({ assetId: 'dark', emotion: 'tension' }),
  ],
)
assert.deepEqual(
  absorbed.map((c) => c.emotion),
  ['warmth', 'tension'],
)
assert.equal(absorbed[1].start, 30, 'the 5s hype beat joined the 90s run, not the 30s one')

// ── An untagged emotion falls back to neutral rather than to silence ───────
const fallback = planMusic(clips([['hype', 60]]), [track({ assetId: 'calm', emotion: 'neutral' })])
assert.equal(fallback[0].assetId, 'calm')
assert.equal(fallback[0].emotion, 'hype', 'the cue records the mood it scored, not the tag it borrowed')
assert.deepEqual(planMusic(clips([['hype', 60]]), [track({ assetId: 'slow', emotion: 'sadness' })]), [])

// ── Several equal tracks for one emotion rotate ────────────────────────────
// Nothing distinguishes these two but when they were last used, and a library
// that owns two tension tracks should hear both.
const rotated = planMusic(
  clips([
    ['tension', 40],
    ['warmth', 40],
    ['tension', 40],
    ['warmth', 40],
    ['tension', 40],
  ]),
  [
    track({ assetId: 'dark-a', emotion: 'tension' }),
    track({ assetId: 'dark-b', emotion: 'tension' }),
    track({ assetId: 'warm', emotion: 'warmth' }),
  ],
)
assert.deepEqual(
  rotated.map((c) => c.assetId),
  ['dark-a', 'warm', 'dark-b', 'warm', 'dark-a'],
  'the library is used, not one track on repeat',
)
assertNoOverlap(rotated, 'rotated')

// Adjacent cues that would play the SAME file back to back are joined instead
// of restarting it mid-phrase.
const joined = planMusic(
  clips([
    ['tension', 40],
    ['sadness', 40],
  ]),
  [track({ assetId: 'one', emotion: 'neutral' })],
)
assert.equal(joined.length, 1, 'one track serving both moods plays through')
assert.equal(joined[0].length, 80)

// ── Energy against intensity ───────────────────────────────────────────────
// The reason the analysis exists: both numbers are 0-1 on the same axis, so a
// driving run gets the driving track rather than whichever was tagged first.
{
  const library = [
    track({ assetId: 'still', emotion: 'tension', energy: 0.15 }),
    track({ assetId: 'driving', emotion: 'tension', energy: 0.9 }),
  ]
  assert.equal(planMusic(clips([['tension', 60, 0.95]]), library)[0].assetId, 'driving')
  assert.equal(planMusic(clips([['tension', 60, 0.1]]), library)[0].assetId, 'still')

  // Intensity is averaged across the run WEIGHTED BY SCREEN TIME — one loud
  // 4-second panel must not outvote fifty seconds of calm.
  const mostlyCalm = clips([
    ['tension', 56, 0.1],
    ['tension', 4, 1],
  ])
  assert.equal(planMusic(mostlyCalm, library)[0].assetId, 'still')

  // A measured track beats an unmeasured one on a close call, but an
  // unmeasured library still scores.
  const unmeasured = planMusic(clips([['tension', 60, 0.5]]), [track({ assetId: 'x', emotion: 'tension' })])
  assert.equal(unmeasured.length, 1)
}

// ── Gain comes from the measurement, not from a constant ───────────────────
{
  const loud = planMusic(clips([['tension', 60]]), [track({ assetId: 'loud', emotion: 'tension', loudnessLufs: -8 })])
  const quiet = planMusic(clips([['tension', 60]]), [track({ assetId: 'quiet', emotion: 'tension', loudnessLufs: -26 })])
  assert.ok(loud[0].gain < quiet[0].gain, 'the louder master is turned down further')
  assert.equal(loud[0].gain, bedGain(-8))
  // 22 dB above bed level is a factor of ~12.6 — nowhere near the 0.18 that one
  // hardcoded number used to give every track.
  assert.ok(Math.abs(loud[0].gain - 0.079) < 0.001, `expected ~0.079, got ${loud[0].gain}`)

  const unmeasured = planMusic(clips([['tension', 60]]), [track({ assetId: 'u', emotion: 'tension', loudnessLufs: null })])
  assert.equal(unmeasured[0].gain, MUSIC.gain.fallback, 'an unmeasured track falls back, audibly not measured')
  assert.ok(bedGain(-60) <= MUSIC.gain.max, 'a very quiet track cannot be boosted past unity')
}

// ── The in-point skips the file's lead-in ──────────────────────────────────
{
  const cue = planMusic(clips([['tension', 60]]), [track({ assetId: 'padded', emotion: 'tension', leadInSeconds: 3, tailSeconds: 2 })])[0]
  assert.equal(cue.offset, 3, 'the bed opens on the music, not on three seconds of nothing')
  assert.equal(cue.start, 0, 'the cue still starts where the run does')
}

// ── Looping ────────────────────────────────────────────────────────────────
{
  // 45 seconds of music under a five-minute run: repeat it.
  const looped = planMusic(clips([['tension', 300]]), [track({ assetId: 'short', emotion: 'tension', duration: 45 })])[0]
  assert.equal(looped.length, 300, 'the cue covers the run')
  assert.equal(looped.loopSeconds, 45, 'by repeating the file')

  // The loop region excludes the file's own silence, or every repeat would
  // replay a gap.
  const padded = planMusic(clips([['tension', 300]]), [
    track({ assetId: 'padded', emotion: 'tension', duration: 45, leadInSeconds: 2, tailSeconds: 3 }),
  ])[0]
  assert.equal(padded.offset, 2)
  assert.equal(padded.loopSeconds, 40, '45 - 2 lead-in - 3 tail')
  assert.equal(playableSeconds(track({ assetId: 'p', duration: 45, leadInSeconds: 2, tailSeconds: 3 })), 40)

  // Too little music to repeat without stuttering: end early instead.
  const stub = planMusic(clips([['tension', 300]]), [
    track({ assetId: 'stub', emotion: 'tension', duration: MUSIC.loop.minRegionSeconds - 1 }),
  ])[0]
  assert.equal(stub.loopSeconds, null)
  assert.equal(stub.length, MUSIC.loop.minRegionSeconds - 1, 'the bed stops when the file does')

  // A track long enough to cover the run is never looped, and a fitting track
  // is preferred over one that would have to loop.
  const preferred = planMusic(clips([['tension', 100]]), [
    track({ assetId: 'short', emotion: 'tension', duration: 30, energy: 0.5 }),
    track({ assetId: 'long', emotion: 'tension', duration: 400, energy: 0.5 }),
  ])[0]
  assert.equal(preferred.assetId, 'long', 'a track that fits beats one that has to loop')
  assert.equal(preferred.loopSeconds, null)

  const unprobed = planMusic(clips([['tension', 300]]), [track({ assetId: 'unprobed', emotion: 'tension', duration: null })])[0]
  assert.equal(unprobed.length, 300, 'an unprobed file is trusted for the length of the cue')
  assert.equal(unprobed.loopSeconds, null)
}

// ── Fades ──────────────────────────────────────────────────────────────────
assert.equal(steady[0].fade, MUSIC.fadeSeconds, 'a long cue gets the full fade')
{
  const stub = planMusic(clips([['tension', 3]]), [track({ assetId: 'dark', emotion: 'tension' })], {
    minCueSeconds: 1,
  })[0]
  assert.equal(stub.fade, 1, 'a 3s cue fades over a third of itself, never over all of it')
  assert.ok(stub.fade * 2 <= stub.length, 'in and out can never overlap')
}

// ── The chooser is a seam ──────────────────────────────────────────────────
// A model chooser drops in here later; placement, crop, loop, gain and fade
// must not care which one ran.
{
  const library = [track({ assetId: 'a', emotion: 'tension' }), track({ assetId: 'b', emotion: 'sadness' })]
  const source = clips([
    ['tension', 60],
    ['sadness', 60],
  ])
  assert.deepEqual(
    planMusic(source, library, { choose: (runs) => runs.map(() => library[1]) }).map((c) => c.assetId),
    ['b'],
    'a chooser that answers the same track for both runs produces one joined cue',
  )
  assert.deepEqual(
    planMusic(source, library, { choose: (runs) => runs.map(() => null) }),
    [],
    'a chooser that declines every run leaves the chapter silent, not broken',
  )
  // The default is the rule-based one.
  assert.deepEqual(
    chooseByRules([{ index: 0, emotion: 'tension', start: 0, length: 60, intensity: 0.5 }], library).map((t) => t?.assetId),
    ['a'],
  )
}

// ── A whole chapter's worth, as the tag model will hand it over ────────────
const chapter = planMusic(
  clips([
    ['neutral', 12, 0.3],
    ['neutral', 9, 0.3],
    ['tension', 14, 0.7],
    ['tension', 11, 0.8],
    ['hype', 4, 0.9],
    ['tension', 22, 0.7],
    ['sadness', 31, 0.4],
    ['sadness', 26, 0.5],
    ['warmth', 8, 0.4],
    ['neutral', 40, 0.2],
  ]),
  [
    track({ assetId: 'calm', emotion: 'neutral', energy: 0.2, loudnessLufs: -18 }),
    track({ assetId: 'dark', emotion: 'tension', energy: 0.8, loudnessLufs: -9 }),
    track({ assetId: 'slow', emotion: 'sadness', energy: 0.35, loudnessLufs: -24 }),
  ],
)
assertNoOverlap(chapter, 'chapter')
assert.ok(chapter.length >= 2 && chapter.length <= 4, `expected a handful of cues, got ${chapter.length}`)
assert.ok(
  chapter.every((c) => c.length >= MUSIC.fadeSeconds * 2),
  'no cue is shorter than its own fades',
)
assert.ok(
  chapter.every((c) => c.gain > 0 && c.gain <= MUSIC.gain.max),
  'every cue is levelled',
)
const covered = chapter.reduce((sum, c) => sum + c.length, 0)
assert.ok(covered > 150, `the score should cover most of a 177s chapter, covered ${covered}s`)

console.log('musicPlan.check.ts: all assertions passed')
